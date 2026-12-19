import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const PLUGIN_DATA_SUBDIR = path.join('plugins-data', 'dsh-multi-agent');
export const DEFAULT_PRESET_ID = 'chat';
const RETIRED_EXTERNAL_PRESET_ID = 'external-agent';
export const DEFAULT_ANTIGRAVITY_MODEL = 'gemini-4-neon';
export const DEFAULT_ANTIGRAVITY_EFFORT = 'high';
export const DEFAULT_CODEX_MODEL = 'gpt-6.2-sol';
export const DEFAULT_CODEX_EFFORT = 'low';
export const DEFAULT_REMOTE_AUTH_BASE = '~/.dsh-agent-bridge/auth';
export const REMOTE_AUTH_CLIENTS_SUBDIR = 'clients';
export const DEFAULT_LIFECYCLE_CONFIG = {
  idleSessionTtlMinutes: 30,
  idleBtwTtlMinutes: 15,
  idleHostTtlMinutes: 35,
};
export const DEFAULT_STORAGE_CONFIG = {
  localCacheRoot: '',
  clientId: '',
  remoteAuthLayout: 'per-client',
};

export function deriveClientId(dataDir = '', hostname = os.hostname()) {
  const digest = crypto
    .createHash('sha256')
    .update(`${String(dataDir || '')}|${String(hostname || '')}`)
    .digest('hex')
    .slice(0, 12);
  return `c-${digest}`;
}

export function normalizeRemoteAuthLayout(raw, fallback = 'per-client') {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'legacy' || val === 'per-client') return val;
  return fallback;
}

export function normalizeRemoteAuthScope(raw) {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'isolated' || val === 'legacy') return val;
  return '';
}

export function normalizeHiddenModels(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const id = String(item || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function normalizeSelectedPlugins(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const id = String(item || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Validate an optional custom local cache/auth root path.
 * Empty string resets to the default plugin auth root; non-empty paths must be
 * concrete subdirectories (never a filesystem root like `C:\` / `/` or `$HOME` itself).
 */
export function validateLocalCacheRoot(raw, homeDir = os.homedir()) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { ok: true, value: '', resolved: '' };
  if (/[\r\n\0]/.test(trimmed)) {
    return { ok: false, errorKey: 'api.storageControl', error: '缓存目录路径包含非法控制字符' };
  }
  const resolved = path.resolve(expandHome(trimmed, homeDir));
  const parsed = path.parse(resolved);
  const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase().replace(/\\+$/, '') : path.resolve(p).replace(/\/+$/, ''));
  const normResolved = norm(resolved);
  const normRoot = norm(parsed.root || '');
  const normHome = norm(homeDir);
  if (!normResolved || normResolved === normRoot) {
    return { ok: false, errorKey: 'api.storageDiskRoot', error: '不能直接将磁盘根目录设为缓存目录，请指定具体子目录（如 D:\\dsh-cache）' };
  }
  if (normResolved === normHome) {
    return { ok: false, errorKey: 'api.storageHomeRoot', error: '不能直接将用户主目录设为缓存目录，请指定具体子目录（如 ~/dsh-cache）' };
  }
  return { ok: true, value: trimmed, resolved };
}

function sanitizeIdleMinutes(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(24 * 60, Math.round(n));
}

export function expandHome(inputPath, homeDir = os.homedir()) {
  if (!inputPath || typeof inputPath !== 'string') return '';
  const trimmed = inputPath.trim();
  if (trimmed === '~') return homeDir;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(homeDir, trimmed.slice(2));
  }
  return trimmed;
}

export function resolveDshHome(env = process.env, homeDir = os.homedir()) {
  const fromEnv = env?.DSH_HOME;
  if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) {
    return path.resolve(expandHome(fromEnv, homeDir));
  }
  return path.resolve(path.join(homeDir, '.dsh'));
}

export function resolveDataDir(config = {}, env = process.env, homeDir = os.homedir()) {
  if (typeof config?.dataDir === 'string' && config.dataDir.trim().length > 0) {
    return path.resolve(expandHome(config.dataDir, homeDir));
  }
  return path.join(resolveDshHome(env, homeDir), PLUGIN_DATA_SUBDIR);
}

export function sanitizeSegment(value, fallback = 'item') {
  const cleaned = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

export function sanitizeEnvMap(raw) {
  const out = {};
  if (!raw) return out;
  if (typeof raw === 'string') {
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim();
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && val.length > 0) {
        out[key] = val;
      }
    }
    return out;
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      const key = String(k || '').trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      if (v === undefined || v === null) continue;
      const val = String(v).trim();
      if (val.length > 0) out[key] = val;
    }
  }
  return out;
}

const REDACTED_ENV_VALUE = '[redacted]';

export function redactHostEnv(env = {}) {
  return Object.fromEntries(Object.entries(env).map(([key, value]) => {
    const secret = /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD)$/i.test(key);
    const proxyCredentials = /(?:^|_)PROXY$/i.test(key) && /^(?:[a-z][a-z0-9+.-]*:\/\/)?[^/?#]*@/i.test(value);
    return [key, secret || proxyCredentials ? REDACTED_ENV_VALUE : value];
  }));
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const text = JSON.stringify(data, null, 2) + '\n';
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(tmpPath, filePath);
  } catch (cause) {
    try { fs.unlinkSync(tmpPath); } catch {}
    throw Object.assign(new Error(`Could not save ${filePath}; retry the operation.`, { cause }), {
      code: cause.code,
      retryable: true,
    });
  }
}

function readJsonSafe(filePath, fallback) {
  let source;
  try {
    source = fs.readFileSync(filePath, 'utf8');
  } catch (cause) {
    if (cause.code === 'ENOENT') return fallback;
    throw new Error(`Could not read ${filePath}: ${cause.code || 'I/O error'}`, { cause });
  }
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw new Error(`Invalid JSON in ${filePath}; repair the file and reload the plugin.`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Expected a JSON object in ${filePath}; repair the file and reload the plugin.`);
  }
  return parsed;
}

export function createDefaultConfig(overrides = {}) {
  return {
    version: 1,
    presetId: typeof overrides.presetId === 'string' && overrides.presetId.trim()
      ? overrides.presetId.trim()
      : DEFAULT_PRESET_ID,
    engines: {
      antigravity: {
        enabled: true,
        defaultModel: DEFAULT_ANTIGRAVITY_MODEL,
        defaultEffort: DEFAULT_ANTIGRAVITY_EFFORT,
        defaultCliPath: '',
        hiddenModels: [],
        btwModel: '',
        btwEffort: '',
      },
      codex: {
        enabled: true,
        defaultModel: DEFAULT_CODEX_MODEL,
        defaultEffort: DEFAULT_CODEX_EFFORT,
        defaultCliPath: '',
        hiddenModels: [],
      },
    },
    btw: {
      provider: '',
      model: '',
      effort: '',
    },
    ui: { showSidebarEntry: false },
    subagents: {
      enabled: true,
    },
    automation: { enabled: false },
    pluginTools: { enabled: false, selectedPlugins: [] },
    lifecycle: {
      ...DEFAULT_LIFECYCLE_CONFIG,
    },
    storage: {
      ...DEFAULT_STORAGE_CONFIG,
      clientId: typeof overrides.clientId === 'string' && overrides.clientId.trim()
        ? sanitizeSegment(overrides.clientId, 'client')
        : deriveClientId(overrides.dataDir || ''),
      remoteAuthLayout: normalizeRemoteAuthLayout(overrides.remoteAuthLayout, 'per-client'),
    },
    hosts: [
      {
        id: 'local',
        type: 'local',
        name: 'Local',
        cliPaths: { antigravity: '', codex: '' },
        env: {},
        authDir: '',
      },
    ],
    mounts: [],
    auth: {},
    probes: {},
  };
}

function normalizeHost(raw) {
  const isLocal = raw?.id === 'local' || raw?.type === 'local';
  const id = isLocal ? 'local' : sanitizeSegment(raw?.id || raw?.name || raw?.sshTarget, `host-${crypto.randomBytes(3).toString('hex')}`);
  const name = String(raw?.name || (isLocal ? 'Local' : raw?.sshTarget || id)).trim() || id;
  const cliPaths = {};
  if (raw?.cliPaths && typeof raw.cliPaths === 'object') {
    for (const [k, v] of Object.entries(raw.cliPaths)) {
      if (typeof v === 'string') cliPaths[k] = v.trim();
    }
  }
  if (typeof raw?.cliPath === 'string' && !cliPaths.antigravity) {
    cliPaths.antigravity = raw.cliPath.trim();
  }
  if (cliPaths.antigravity === undefined) cliPaths.antigravity = '';
  if (cliPaths.codex === undefined) cliPaths.codex = '';

  const base = {
    id,
    type: isLocal ? 'local' : 'ssh',
    name,
    cliPaths,
    env: sanitizeEnvMap(raw?.env),
    ...(typeof raw?.platform === 'string' && raw.platform.trim() ? { platform: raw.platform.trim() } : {}),
  };

  if (raw?.authDirs && typeof raw.authDirs === 'object') {
    const cleanDirs = {};
    for (const [k, v] of Object.entries(raw.authDirs)) {
      if (typeof v === 'string' && v.trim()) cleanDirs[k] = v.trim();
    }
    if (Object.keys(cleanDirs).length > 0) base.authDirs = cleanDirs;
  }

  if (isLocal) {
    base.authDir = typeof raw?.authDir === 'string' ? raw.authDir.trim() : '';
  } else {
    base.sshTarget = String(raw?.sshTarget || '').trim();
    base.remoteAuthDir = typeof raw?.remoteAuthDir === 'string' ? raw.remoteAuthDir.trim() : '';
    const scope = normalizeRemoteAuthScope(raw?.remoteAuthScope);
    if (scope) base.remoteAuthScope = scope;
    base.sshArgs = Array.isArray(raw?.sshArgs)
      ? raw.sshArgs.map((s) => String(s).trim()).filter(Boolean)
      : [];
  }
  return base;
}

function normalizeMount(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  const hostId = String(raw.hostId || '').trim();
  const remotePath = String(raw.remotePath || '').trim();
  const localAnchor = String(raw.localAnchor || '').trim();
  if (!id || !hostId || !remotePath || !localAnchor) return null;
  return {
    id,
    hostId,
    title: String(raw.title || path.posix.basename(remotePath) || id).trim(),
    remotePath: remotePath.length > 1 ? remotePath.replace(/\/+$/, '') : remotePath,
    localAnchor,
    workspaceId: raw.workspaceId ? String(raw.workspaceId) : null,
    createdAt: raw.createdAt || new Date().toISOString(),
  };
}

function normalizeAuthRecord(raw) {
  if (!raw || typeof raw !== 'object') {
    return { status: 'logged_out', account: null, loggedInAt: null, loggedOutAt: null };
  }
  const status = raw.status === 'logged_in' ? 'logged_in' : 'logged_out';
  return {
    status,
    account: typeof raw.account === 'string' && raw.account.trim() ? raw.account.trim() : null,
    loggedInAt: typeof raw.loggedInAt === 'string' ? raw.loggedInAt : null,
    loggedOutAt: typeof raw.loggedOutAt === 'string' ? raw.loggedOutAt : null,
  };
}

export class BridgeStore {
  constructor({ dataDir, presetId, logger = console } = {}) {
    this.dataDir = path.resolve(dataDir || resolveDataDir());
    this.configFile = path.join(this.dataDir, 'config.json');
    this.linksFile = path.join(this.dataDir, 'links.json');
    this.catalogsFile = path.join(this.dataDir, 'catalogs.json');
    this.authRoot = path.join(this.dataDir, 'auth');
    this.anchorsRoot = path.join(this.dataDir, 'anchors');
    this.runtimeRoot = path.join(this.dataDir, 'runtime');
    this.logger = logger;
    this.presetIdOverride = typeof presetId === 'string' && presetId.trim() ? presetId.trim() : null;
    this.config = this._loadConfig();
    this.links = this._loadLinks();
    this.catalogs = this._loadCatalogs();
  }

  _loadCatalogs() {
    try {
      if (!fs.existsSync(this.catalogsFile)) return {};
      const parsed = JSON.parse(fs.readFileSync(this.catalogsFile, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  _loadConfig() {
    const defaultClientId = deriveClientId(this.dataDir);
    const defaults = createDefaultConfig({
      presetId: this.presetIdOverride,
      dataDir: this.dataDir,
      clientId: defaultClientId,
      remoteAuthLayout: 'per-client',
    });
    const raw = readJsonSafe(this.configFile, null);
    if (!raw) return defaults;

    const rawHostsCheck = Array.isArray(raw.hosts) ? raw.hosts : [];
    const hasExistingSshHost = rawHostsCheck.some(
      (h) => h && typeof h === 'object' && h.id !== 'local' && h.type !== 'local'
    );
    const inferredRemoteLayout = hasExistingSshHost ? 'legacy' : 'per-client';
    const savedClientId = raw.storage?.clientId || raw.clientId;
    const rawClientId = typeof savedClientId === 'string' && savedClientId.trim()
      ? savedClientId
      : defaultClientId;

    const rawAg = raw.engines?.antigravity && typeof raw.engines.antigravity === 'object' ? raw.engines.antigravity : {};
    const rawCx = raw.engines?.codex && typeof raw.engines.codex === 'object' ? raw.engines.codex : {};

    const rawPresetId = typeof raw.presetId === 'string' ? raw.presetId.trim() : '';
    const migratedPresetId = rawPresetId && rawPresetId !== RETIRED_EXTERNAL_PRESET_ID
      ? rawPresetId
      : defaults.presetId;

    const merged = {
      version: 1,
      presetId: this.presetIdOverride || migratedPresetId,
      engines: {
        antigravity: {
          ...defaults.engines.antigravity,
          ...rawAg,
          defaultModel: (typeof rawAg.defaultModel === 'string' && rawAg.defaultModel.trim())
            ? rawAg.defaultModel.trim()
            : defaults.engines.antigravity.defaultModel,
          defaultEffort: typeof rawAg.defaultEffort === 'string'
            ? rawAg.defaultEffort.trim()
            : defaults.engines.antigravity.defaultEffort,
          hiddenModels: normalizeHiddenModels(rawAg.hiddenModels),
        },
        codex: {
          ...defaults.engines.codex,
          ...rawCx,
          defaultModel: (typeof rawCx.defaultModel === 'string' && rawCx.defaultModel.trim())
            ? rawCx.defaultModel.trim()
            : defaults.engines.codex.defaultModel,
          defaultEffort: (typeof rawCx.defaultEffort === 'string' && rawCx.defaultEffort.trim())
            ? rawCx.defaultEffort.trim()
            : defaults.engines.codex.defaultEffort,
          hiddenModels: normalizeHiddenModels(rawCx.hiddenModels),
        },
      },
      btw: {
        provider: typeof raw.btw?.provider === 'string'
          ? raw.btw.provider.trim()
          : (raw.engines?.antigravity?.btwModel ? 'antigravity' : ''),
        model: typeof raw.btw?.model === 'string'
          ? raw.btw.model.trim()
          : (typeof raw.engines?.antigravity?.btwModel === 'string' ? raw.engines.antigravity.btwModel.trim() : ''),
        effort: typeof raw.btw?.effort === 'string'
          ? raw.btw.effort.trim()
          : (typeof raw.engines?.antigravity?.btwEffort === 'string' ? raw.engines.antigravity.btwEffort.trim() : ''),
      },
      ui: { showSidebarEntry: raw.ui?.showSidebarEntry === true },
      subagents: {
        enabled: typeof raw.subagents?.enabled === 'boolean' ? raw.subagents.enabled : true,
      },
      automation: {
        enabled: Object.hasOwn(raw, 'automation') ? raw.automation?.enabled === true : raw.subagents?.enabled === true,
      },
      pluginTools: {
        enabled: raw.pluginTools?.enabled === true,
        selectedPlugins: normalizeSelectedPlugins(raw.pluginTools?.selectedPlugins),
      },
      lifecycle: {
        idleSessionTtlMinutes: sanitizeIdleMinutes(
          raw.lifecycle?.idleSessionTtlMinutes,
          DEFAULT_LIFECYCLE_CONFIG.idleSessionTtlMinutes
        ),
        idleBtwTtlMinutes: sanitizeIdleMinutes(
          raw.lifecycle?.idleBtwTtlMinutes,
          DEFAULT_LIFECYCLE_CONFIG.idleBtwTtlMinutes
        ),
        idleHostTtlMinutes: sanitizeIdleMinutes(
          raw.lifecycle?.idleHostTtlMinutes,
          DEFAULT_LIFECYCLE_CONFIG.idleHostTtlMinutes
        ),
      },
      storage: {
        localCacheRoot: (() => {
          const check = validateLocalCacheRoot(raw.storage?.localCacheRoot);
          return check.ok ? check.value : '';
        })(),
        clientId: rawClientId,
        remoteAuthLayout: normalizeRemoteAuthLayout(raw.storage?.remoteAuthLayout, inferredRemoteLayout),
      },
      hosts: [],
      mounts: [],
      auth: {},
      probes: {},
    };

    const rawHosts = Array.isArray(raw.hosts) ? raw.hosts : [];
    const seen = new Set();
    for (const h of rawHosts) {
      const norm = normalizeHost(h);
      if (seen.has(norm.id)) continue;
      seen.add(norm.id);
      merged.hosts.push(norm);
    }
    if (!seen.has('local')) {
      merged.hosts.unshift(defaults.hosts[0]);
    } else {
      // Keep local first
      merged.hosts.sort((a, b) => (a.id === 'local' ? -1 : b.id === 'local' ? 1 : 0));
    }

    const rawMounts = Array.isArray(raw.mounts) ? raw.mounts : [];
    for (const m of rawMounts) {
      const norm = normalizeMount(m);
      if (norm) merged.mounts.push(norm);
    }

    if (raw.auth && typeof raw.auth === 'object') {
      for (const [hostId, perEngine] of Object.entries(raw.auth)) {
        if (!perEngine || typeof perEngine !== 'object') continue;
        merged.auth[hostId] = {};
        for (const [engine, rec] of Object.entries(perEngine)) {
          merged.auth[hostId][engine] = normalizeAuthRecord(rec);
        }
      }
    }

    if (raw.probes && typeof raw.probes === 'object' && !Array.isArray(raw.probes)) {
      for (const [hostId, perEngine] of Object.entries(raw.probes)) {
        if (!perEngine || typeof perEngine !== 'object' || Array.isArray(perEngine)) continue;
        const cleanHost = {};
        for (const eng of ['antigravity', 'codex']) {
          const p = perEngine[eng];
          if (p && typeof p === 'object' && p.ok === true) {
            cleanHost[eng] = {
              ok: true,
              reachable: p.reachable !== false,
              cliPath: typeof p.cliPath === 'string' ? p.cliPath : '',
              cliVersion: typeof p.cliVersion === 'string' ? p.cliVersion : '',
              platform: typeof p.platform === 'string' ? p.platform : '',
              checkedAt: typeof p.checkedAt === 'string' ? p.checkedAt : '',
              persisted: true,
            };
          }
        }
        if (Object.keys(cleanHost).length > 0) merged.probes[hostId] = cleanHost;
      }
    }

    return merged;
  }

  _loadLinks() {
    return readJsonSafe(this.linksFile, {});
  }

  saveConfig() {
    atomicWriteJson(this.configFile, this.config);
  }

  saveLinks() {
    atomicWriteJson(this.linksFile, this.links);
  }

  getConfig() {
    return this.config;
  }

  getPresetId() {
    return this.config.presetId || DEFAULT_PRESET_ID;
  }

  getEngineConfig(engine = 'antigravity') {
    return this.config.engines[engine] || { enabled: false };
  }

  updateSettings(patch = {}) {
    const candidate = structuredClone(this.config);
    if (typeof patch.presetId === 'string' && patch.presetId.trim()) {
      candidate.presetId = patch.presetId.trim();
    }
    if (patch.engines && typeof patch.engines === 'object') {
      for (const [engineId, engPatch] of Object.entries(patch.engines)) {
        if (!Object.hasOwn(candidate.engines, engineId) || !engPatch || typeof engPatch !== 'object') continue;
        const cur = candidate.engines[engineId] || { enabled: false };
        const next = { ...cur };
        if (typeof engPatch.enabled === 'boolean') next.enabled = engPatch.enabled;
        if (typeof engPatch.defaultModel === 'string') next.defaultModel = engPatch.defaultModel.trim();
        if (typeof engPatch.defaultEffort === 'string') next.defaultEffort = engPatch.defaultEffort.trim();
        if (typeof engPatch.defaultCliPath === 'string') next.defaultCliPath = engPatch.defaultCliPath.trim();
        if (Array.isArray(engPatch.hiddenModels)) next.hiddenModels = normalizeHiddenModels(engPatch.hiddenModels);
        if (typeof engPatch.btwModel === 'string') next.btwModel = engPatch.btwModel.trim();
        if (typeof engPatch.btwEffort === 'string') next.btwEffort = engPatch.btwEffort.trim();
        candidate.engines[engineId] = next;
      }
    }
    if (typeof patch.ui?.showSidebarEntry === 'boolean') {
      candidate.ui.showSidebarEntry = patch.ui.showSidebarEntry;
    }
    for (const key of ['subagents', 'automation']) {
      if (typeof patch[key]?.enabled === 'boolean') {
        candidate[key] = { enabled: patch[key].enabled };
      }
    }
    if (patch.pluginTools && typeof patch.pluginTools === 'object') {
      const curPt = this.getPluginToolsConfig();
      candidate.pluginTools = {
        enabled: typeof patch.pluginTools.enabled === 'boolean' ? patch.pluginTools.enabled : curPt.enabled,
        selectedPlugins: Array.isArray(patch.pluginTools.selectedPlugins)
          ? normalizeSelectedPlugins(patch.pluginTools.selectedPlugins)
          : curPt.selectedPlugins,
      };
    }
    if (patch.lifecycle && typeof patch.lifecycle === 'object') {
      const curLc = this.getLifecycleConfig();
      candidate.lifecycle = {
        idleSessionTtlMinutes: patch.lifecycle.idleSessionTtlMinutes !== undefined
          ? sanitizeIdleMinutes(patch.lifecycle.idleSessionTtlMinutes, curLc.idleSessionTtlMinutes)
          : curLc.idleSessionTtlMinutes,
        idleBtwTtlMinutes: patch.lifecycle.idleBtwTtlMinutes !== undefined
          ? sanitizeIdleMinutes(patch.lifecycle.idleBtwTtlMinutes, curLc.idleBtwTtlMinutes)
          : curLc.idleBtwTtlMinutes,
        idleHostTtlMinutes: patch.lifecycle.idleHostTtlMinutes !== undefined
          ? sanitizeIdleMinutes(patch.lifecycle.idleHostTtlMinutes, curLc.idleHostTtlMinutes)
          : curLc.idleHostTtlMinutes,
      };
    }
    if (patch.storage && typeof patch.storage === 'object') {
      const nextStorage = {
        ...DEFAULT_STORAGE_CONFIG,
        ...(candidate.storage || {}),
      };
      if (typeof patch.storage.localCacheRoot === 'string') {
        const check = validateLocalCacheRoot(patch.storage.localCacheRoot);
        if (!check.ok) {
          throw new Error(check.error);
        }
        nextStorage.localCacheRoot = check.value;
      }
      if (typeof patch.storage.remoteAuthLayout === 'string') {
        nextStorage.remoteAuthLayout = normalizeRemoteAuthLayout(
          patch.storage.remoteAuthLayout,
          nextStorage.remoteAuthLayout || 'per-client'
        );
      }
      if (typeof patch.storage.clientId === 'string' && patch.storage.clientId.trim()) {
        nextStorage.clientId = sanitizeSegment(patch.storage.clientId, this.getClientId());
      }
      candidate.storage = nextStorage;
    }
    atomicWriteJson(this.configFile, candidate);
    this.config = candidate;
    return this.config;
  }

  getHiddenModels(engine = 'antigravity') {
    return normalizeHiddenModels(this.config.engines?.[engine]?.hiddenModels);
  }

  getClientId() {
    const raw = this.config.storage?.clientId;
    if (typeof raw === 'string' && raw.trim()) {
      return sanitizeSegment(raw, deriveClientId(this.dataDir));
    }
    return deriveClientId(this.dataDir);
  }

  getStorageConfig() {
    const raw = this.config.storage || {};
    const localCacheRoot = typeof raw.localCacheRoot === 'string' ? raw.localCacheRoot.trim() : '';
    const defaultLocalAuthRoot = path.join(this.authRoot, 'local');
    const effectiveLocalCacheRoot = localCacheRoot
      ? path.resolve(expandHome(localCacheRoot))
      : defaultLocalAuthRoot;
    const clientId = this.getClientId();
    const remoteAuthLayout = normalizeRemoteAuthLayout(raw.remoteAuthLayout, 'per-client');
    return {
      localCacheRoot,
      effectiveLocalCacheRoot,
      defaultLocalAuthRoot,
      clientId,
      remoteAuthLayout,
      legacyRemoteAuthBase: DEFAULT_REMOTE_AUTH_BASE,
      isolatedRemoteAuthBase: `${DEFAULT_REMOTE_AUTH_BASE}/${REMOTE_AUTH_CLIENTS_SUBDIR}/${clientId}`,
    };
  }

  getSubagentsConfig() {
    const raw = this.config.subagents || {};
    return {
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    };
  }

  getAutomationConfig() {
    return { enabled: this.config.automation?.enabled === true };
  }

  getPluginToolsConfig() {
    const raw = this.config.pluginTools || {};
    return {
      enabled: raw.enabled === true,
      selectedPlugins: normalizeSelectedPlugins(raw.selectedPlugins),
    };
  }

  getLifecycleConfig() {
    const raw = this.config.lifecycle || {};
    return {
      idleSessionTtlMinutes: sanitizeIdleMinutes(
        raw.idleSessionTtlMinutes,
        DEFAULT_LIFECYCLE_CONFIG.idleSessionTtlMinutes
      ),
      idleBtwTtlMinutes: sanitizeIdleMinutes(
        raw.idleBtwTtlMinutes,
        DEFAULT_LIFECYCLE_CONFIG.idleBtwTtlMinutes
      ),
      idleHostTtlMinutes: sanitizeIdleMinutes(
        raw.idleHostTtlMinutes,
        DEFAULT_LIFECYCLE_CONFIG.idleHostTtlMinutes
      ),
    };
  }

  getBridgeRuntimeFile() {
    return path.join(this.runtimeRoot, 'bridge-endpoint.json');
  }

  getBtwConfig() {
    const btw = this.config.btw || {};
    const legacy = this.config.engines?.antigravity || {};
    const model = typeof btw.model === 'string' && btw.model.trim()
      ? btw.model.trim()
      : (typeof legacy.btwModel === 'string' ? legacy.btwModel.trim() : '');
    const provider = typeof btw.provider === 'string' && btw.provider.trim()
      ? btw.provider.trim()
      : (model ? 'antigravity' : '');
    const effort = typeof btw.effort === 'string' && btw.effort.trim()
      ? btw.effort.trim()
      : (typeof legacy.btwEffort === 'string' ? legacy.btwEffort.trim() : '');
    return { provider, model, effort };
  }

  setBtwConfig({ provider, model, effort } = {}) {
    if (!this.config.btw || typeof this.config.btw !== 'object') {
      this.config.btw = { provider: '', model: '', effort: '' };
    }
    if (typeof provider === 'string') this.config.btw.provider = provider.trim();
    if (typeof model === 'string') {
      this.config.btw.model = model.trim();
      if (!this.config.btw.model) {
        this.config.btw.provider = '';
      } else if (!this.config.btw.provider && typeof provider !== 'string') {
        this.config.btw.provider = 'antigravity';
      }
    }
    if (typeof effort === 'string') this.config.btw.effort = effort.trim();
    // Keep legacy fields cleared/synced so old configs stay consistent
    if (this.config.engines?.antigravity) {
      this.config.engines.antigravity.btwModel = this.config.btw.provider === 'antigravity' ? this.config.btw.model : '';
      this.config.engines.antigravity.btwEffort = this.config.btw.effort;
    }
    this.saveConfig();
    return this.getBtwConfig();
  }

  getHosts() {
    return this.config.hosts;
  }

  getHost(hostId) {
    return this.config.hosts.find((h) => h.id === hostId) || null;
  }

  getLocalHost() {
    return this.getHost('local') || createDefaultConfig().hosts[0];
  }

  upsertHost(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('Invalid host payload');
    }
    const isLocal = input.id === 'local' || input.type === 'local';
    if (!isLocal) {
      const sshTarget = String(input.sshTarget || '').trim();
      if (!sshTarget) throw new Error('远端主机必须填写 SSH Target（例如 ~/.ssh/config 中的主机别名或 user@host）');
      if (/[\r\n\0]/.test(sshTarget)) throw new Error('SSH Target 包含非法字符');
    }

    let id = isLocal ? 'local' : String(input.id || '').trim();
    const existingIdx = this.config.hosts.findIndex((host) => host.id === id);
    if (!id) {
      const baseSlug = sanitizeSegment(input.name || input.sshTarget, 'ssh');
      id = baseSlug === 'local' ? `ssh-${crypto.randomBytes(3).toString('hex')}` : baseSlug;
      while (this.config.hosts.some((h) => h.id === id)) {
        id = `${baseSlug}-${crypto.randomBytes(2).toString('hex')}`;
      }
    }

    const existing = existingIdx >= 0 ? this.config.hosts[existingIdx] : null;
    const env = sanitizeEnvMap(input.env);
    for (const key of Object.keys(env)) {
      if (env[key] !== REDACTED_ENV_VALUE) continue;
      if (Object.hasOwn(existing?.env || {}, key)) env[key] = existing.env[key];
      else delete env[key];
    }
    const mergedPlatform = typeof input.platform === 'string'
      ? input.platform.trim()
      : (existing?.platform || '');
    const explicitScope = normalizeRemoteAuthScope(input.remoteAuthScope);
    // Newly created SSH hosts always default to per-client isolated remote paths
    // so multi-device setups never collide, while pre-existing SSH hosts preserve
    // their existing scope until explicitly migrated.
    const mergedRemoteAuthScope = isLocal
      ? ''
      : (explicitScope || existing?.remoteAuthScope || (existing ? '' : 'isolated'));
    const normalized = normalizeHost({
      ...input,
      env,
      id,
      type: isLocal ? 'local' : 'ssh',
      platform: mergedPlatform,
      ...(mergedRemoteAuthScope ? { remoteAuthScope: mergedRemoteAuthScope } : {}),
    });
    const hosts = [...this.config.hosts];
    if (existingIdx >= 0) hosts[existingIdx] = normalized;
    else hosts.push(normalized);
    const candidate = { ...this.config, hosts };
    atomicWriteJson(this.configFile, candidate);
    this.config = candidate;
    return normalized;
  }

  updateHostPlatform(hostId, platform) {
    const clean = String(platform || '').trim();
    if (!clean || /^unknown(\/unknown)?$/i.test(clean)) return false;
    const host = this.getHost(hostId);
    if (!host) return false;
    if (host.platform === clean) return false;
    host.platform = clean;
    this.saveConfig();
    return true;
  }

  getHostProbe(hostId, engine) {
    if (!hostId || !engine) return null;
    return this.config.probes?.[hostId]?.[engine] || null;
  }

  setHostProbe(hostId, engine, probe) {
    if (!hostId || !engine) return;
    const prevProbes = this.config.probes && typeof this.config.probes === 'object' ? this.config.probes : {};
    if (probe && probe.ok === true) {
      const summary = {
        ok: true,
        reachable: probe.reachable !== false,
        cliPath: typeof probe.cliPath === 'string' ? probe.cliPath : '',
        cliVersion: typeof probe.cliVersion === 'string' ? probe.cliVersion : '',
        platform: typeof probe.platform === 'string' ? probe.platform : '',
        checkedAt: typeof probe.checkedAt === 'string' ? probe.checkedAt : new Date().toISOString(),
        persisted: true,
      };
      const prev = prevProbes[hostId]?.[engine];
      if (
        prev &&
        prev.ok === true &&
        prev.cliPath === summary.cliPath &&
        prev.cliVersion === summary.cliVersion &&
        prev.platform === summary.platform
      ) {
        return;
      }
      const nextProbes = {
        ...prevProbes,
        [hostId]: { ...(prevProbes[hostId] || {}), [engine]: summary },
      };
      const candidate = { ...this.config, probes: nextProbes };
      atomicWriteJson(this.configFile, candidate);
      this.config = candidate;
    } else if (prevProbes[hostId]?.[engine]) {
      const nextHostProbes = { ...prevProbes[hostId] };
      delete nextHostProbes[engine];
      const nextProbes = { ...prevProbes };
      if (Object.keys(nextHostProbes).length === 0) {
        delete nextProbes[hostId];
      } else {
        nextProbes[hostId] = nextHostProbes;
      }
      const candidate = { ...this.config, probes: nextProbes };
      atomicWriteJson(this.configFile, candidate);
      this.config = candidate;
    }
  }

  deleteHost(hostId) {
    if (hostId === 'local') {
      throw new Error('Cannot delete the built-in Local host');
    }
    if (!this.getHost(hostId)) return false;
    const auth = { ...this.config.auth };
    delete auth[hostId];
    const probes = { ...(this.config.probes || {}) };
    delete probes[hostId];
    const candidate = { ...this.config, hosts: this.config.hosts.filter((h) => h.id !== hostId), auth, probes };
    const linkEntries = Object.entries(this.links);
    const remainingLinks = linkEntries.filter(([, link]) => link?.hostId !== hostId);
    const links = remainingLinks.length === linkEntries.length ? this.links : Object.fromEntries(remainingLinks);
    // Keep the host available for retry if link cleanup fails. Restore links if config cannot commit.
    if (links !== this.links) atomicWriteJson(this.linksFile, links);
    try {
      atomicWriteJson(this.configFile, candidate);
    } catch (err) {
      if (links !== this.links) {
        try {
          this.saveLinks();
        } catch (rollbackError) {
          this.links = links;
          throw new AggregateError([err, rollbackError], err.message);
        }
      }
      throw err;
    }
    this.config = candidate;
    this.links = links;
    return true;
  }

  getMounts() {
    return this.config.mounts;
  }

  getMount(mountId) {
    return this.config.mounts.find((m) => m.id === mountId) || null;
  }

  addMountRecord(record) {
    const norm = normalizeMount(record);
    if (!norm) throw new Error('Invalid mount record');
    const mounts = [...this.config.mounts];
    const idx = mounts.findIndex((m) => m.id === norm.id);
    if (idx >= 0) mounts[idx] = norm;
    else mounts.push(norm);
    const candidate = { ...this.config, mounts };
    atomicWriteJson(this.configFile, candidate);
    this.config = candidate;
    return norm;
  }

  updateMountRecord(mountId, patch = {}) {
    const mount = this.getMount(mountId);
    if (!mount) return null;
    const updated = { ...mount, ...patch };
    const candidate = { ...this.config, mounts: this.config.mounts.map((m) => m === mount ? updated : m) };
    atomicWriteJson(this.configFile, candidate);
    this.config = candidate;
    return updated;
  }

  removeMountRecord(mountId) {
    const idx = this.config.mounts.findIndex((m) => m.id === mountId);
    if (idx < 0) return null;
    const removed = this.config.mounts[idx];
    const candidate = { ...this.config, mounts: this.config.mounts.filter((_, i) => i !== idx) };
    atomicWriteJson(this.configFile, candidate);
    this.config = candidate;
    return removed;
  }

  getLegacyRemoteAuthDir(engine = 'antigravity') {
    const eng = sanitizeSegment(engine, 'antigravity');
    return `${DEFAULT_REMOTE_AUTH_BASE}/${eng}`;
  }

  getIsolatedRemoteAuthDir(host, engine = 'antigravity') {
    const eng = sanitizeSegment(engine, 'antigravity');
    const clientId = this.getClientId();
    const hostSlug = sanitizeSegment(host?.id, 'remote');
    return `${DEFAULT_REMOTE_AUTH_BASE}/${REMOTE_AUTH_CLIENTS_SUBDIR}/${clientId}/${hostSlug}/${eng}`;
  }

  isHostUsingIsolatedRemoteAuth(host) {
    if (!host || host.type !== 'ssh') return false;
    const scope = normalizeRemoteAuthScope(host.remoteAuthScope);
    if (scope === 'isolated') return true;
    if (scope === 'legacy') return false;
    return normalizeRemoteAuthLayout(this.config.storage?.remoteAuthLayout, 'per-client') === 'per-client';
  }

  getRemoteAuthMigrationInfo(host, engine = 'antigravity') {
    const eng = sanitizeSegment(engine, 'antigravity');
    if (!host || host.type !== 'ssh') {
      return {
        isRemote: false,
        customOverride: false,
        usingLegacyDefault: false,
        canMigrate: false,
        currentDir: host ? this.getAuthDirForHost(host, eng) : '',
        legacyDir: '',
        isolatedDir: '',
      };
    }
    const legacyDir = this.getLegacyRemoteAuthDir(eng);
    const isolatedDir = this.getIsolatedRemoteAuthDir(host, eng);
    const customEngineDir = typeof host?.authDirs?.[eng] === 'string' ? host.authDirs[eng].trim() : '';
    const customLegacyAg = eng === 'antigravity' && typeof host?.remoteAuthDir === 'string' ? host.remoteAuthDir.trim() : '';
    const customOverride = Boolean(customEngineDir || customLegacyAg);
    const currentDir = this.getAuthDirForHost(host, eng);
    const usingLegacyDefault = !customOverride && !this.isHostUsingIsolatedRemoteAuth(host);
    return {
      isRemote: true,
      customOverride,
      usingLegacyDefault,
      canMigrate: usingLegacyDefault && currentDir !== isolatedDir,
      currentDir,
      legacyDir,
      isolatedDir,
    };
  }

  setHostRemoteAuthScope(hostId, scope = 'isolated') {
    const host = this.getHost(hostId);
    if (!host || host.type !== 'ssh') {
      throw new Error(`未找到远端 SSH 主机：${hostId}`);
    }
    const cleanScope = normalizeRemoteAuthScope(scope);
    if (!cleanScope) {
      throw new Error(`无效的远端隔离策略：${scope}`);
    }
    const updated = { ...host, remoteAuthScope: cleanScope };
    const candidate = { ...this.config, hosts: this.config.hosts.map((h) => h === host ? updated : h) };
    // Upgrade global default layout once no SSH host remains on legacy default
    const sshHosts = candidate.hosts.filter((h) => h.type === 'ssh');
    if (sshHosts.length > 0 && sshHosts.every((h) => this.isHostUsingIsolatedRemoteAuth(h))) {
      candidate.storage = {
        ...DEFAULT_STORAGE_CONFIG,
        ...(this.config.storage || {}),
        clientId: this.getClientId(),
        remoteAuthLayout: 'per-client',
      };
    }
    atomicWriteJson(this.configFile, candidate);
    this.config = candidate;
    return updated;
  }

  getAuthDirForHost(host, engine = 'antigravity') {
    const eng = sanitizeSegment(engine, 'antigravity');
    const customEngineDir = host?.authDirs?.[eng];
    if (host.type === 'local') {
      if (typeof customEngineDir === 'string' && customEngineDir.trim()) {
        return path.resolve(expandHome(customEngineDir));
      }
      if (eng === 'antigravity' && host.authDir && host.authDir.trim()) {
        return path.resolve(expandHome(host.authDir));
      }
      const customLocalRoot = typeof this.config.storage?.localCacheRoot === 'string'
        ? this.config.storage.localCacheRoot.trim()
        : '';
      if (host.id === 'local' && customLocalRoot) {
        return path.join(path.resolve(expandHome(customLocalRoot)), eng);
      }
      return path.join(this.authRoot, sanitizeSegment(host.id, 'local'), eng);
    }
    if (typeof customEngineDir === 'string' && customEngineDir.trim()) {
      return customEngineDir.trim();
    }
    if (eng === 'antigravity' && host.remoteAuthDir && host.remoteAuthDir.trim()) {
      return host.remoteAuthDir.trim();
    }
    if (this.isHostUsingIsolatedRemoteAuth(host)) {
      return this.getIsolatedRemoteAuthDir(host, eng);
    }
    return this.getLegacyRemoteAuthDir(eng);
  }

  getAnchorDir(hostId, mountId) {
    return path.join(this.anchorsRoot, sanitizeSegment(hostId, 'remote'), sanitizeSegment(mountId, 'mount'));
  }

  getAuthRecord(hostId, engine = 'antigravity') {
    return normalizeAuthRecord(this.config.auth?.[hostId]?.[engine]);
  }

  setAuthRecord(hostId, engine = 'antigravity', patch = {}) {
    const prev = this.getAuthRecord(hostId, engine);
    const next = normalizeAuthRecord({ ...prev, ...patch });
    const auth = { ...this.config.auth, [hostId]: { ...this.config.auth[hostId], [engine]: next } };
    const candidate = { ...this.config, auth };
    atomicWriteJson(this.configFile, candidate);
    this.config = candidate;
    return next;
  }

  getLink(dshSessionId, engine = null) {
    const rec = this.links[dshSessionId] || null;
    if (!rec) return null;
    if (!engine || rec.engine === engine) return rec;
    return rec.byEngine?.[engine] || null;
  }

  setLink(dshSessionId, record) {
    const strip = ({ byEngine: _, ...rest } = {}) => rest;
    const prev = this.links[dshSessionId];
    const now = new Date().toISOString();
    const clean = strip(record);
    const byEngine = Object.fromEntries(
      Object.entries(prev?.byEngine || {}).filter(([, s]) => s && typeof s === 'object').map(([k, s]) => [k, strip(s)])
    );
    if (prev?.engine && !byEngine[prev.engine]) byEngine[prev.engine] = strip(prev);
    if (clean.engine) byEngine[clean.engine] = { ...clean, updatedAt: now };
    this.links[dshSessionId] = { ...clean, updatedAt: now, ...(Object.keys(byEngine).length ? { byEngine } : {}) };
    this.saveLinks();
    return this.links[dshSessionId];
  }

  deleteLink(dshSessionId) {
    if (this.links[dshSessionId]) {
      delete this.links[dshSessionId];
      this.saveLinks();
      return true;
    }
    return false;
  }

  getCachedCatalog(engine) {
    const entry = this.catalogs?.[engine];
    if (!entry || !Array.isArray(entry.models) || entry.models.length === 0) return null;
    return {
      models: entry.models,
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : null,
    };
  }

  setCachedCatalog(engine, models) {
    if (!engine || !Array.isArray(models) || models.length === 0) return null;
    const nextEntry = {
      models,
      updatedAt: new Date().toISOString(),
    };
    const prevModels = this.catalogs?.[engine]?.models;
    const changed = JSON.stringify(prevModels || null) !== JSON.stringify(models);
    const candidate = { ...(this.catalogs || {}), [engine]: nextEntry };
    if (changed || !this.catalogs?.[engine]?.updatedAt) {
      atomicWriteJson(this.catalogsFile, candidate);
    }
    this.catalogs = candidate;
    return nextEntry;
  }

  deleteLinksForHost(hostId, engine = null) {
    const matches = (r, eng) => r?.hostId === hostId && (!engine || (r.engine || eng) === engine);
    let changed = false;
    for (const [sid, rec] of Object.entries(this.links)) {
      if (!rec || typeof rec !== 'object') continue;
      const topMatches = matches(rec, rec.engine);
      const remaining = {};
      let slotsChanged = false;
      for (const [eng, slot] of Object.entries(rec.byEngine || {})) {
        if (matches(slot, eng)) slotsChanged = true;
        else if (slot && typeof slot === 'object') remaining[eng] = slot;
      }
      if (!topMatches && !slotsChanged) continue;
      changed = true;
      const fallback = Object.values(remaining).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0];
      if (topMatches) {
        if (fallback) this.links[sid] = { ...fallback, byEngine: remaining };
        else delete this.links[sid];
      } else {
        this.links[sid] = { ...rec, byEngine: remaining };
      }
    }
    if (changed) this.saveLinks();
    return changed;
  }
}
