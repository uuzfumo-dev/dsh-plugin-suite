import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import tls from 'node:tls';
import { APP_DATA_DIR_NAME } from './host-runner.js';

export const CLOUD_CODE_ENDPOINT = 'https://daily-cloudcode-pa.googleapis.com';
export const CLOUD_CODE_USER_AGENT = 'antigravity/hub/2.24.0';

const ALLOWED_QUOTA_HOSTS = new Set([
  'daily-cloudcode-pa.googleapis.com',
  'cloudcode-pa.googleapis.com',
]);
const MAX_HTTP_RESPONSE_BYTES = 512 * 1024;
const DEFAULT_QUOTA_TTL_MS = 2 * 60 * 1000;
const PROJECT_CACHE_TTL_MS = 60 * 60 * 1000;

function clampPercent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function normalizeIsoTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    const ms = value < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const s = String(value).trim();
  if (!s) return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    return normalizeIsoTimestamp(Number(s));
  }
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

function formatPlanLabel(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  const map = {
    free: 'Free',
    go: 'Go',
    plus: 'Plus',
    pro: 'Pro',
    team: 'Team',
    business: 'Business',
    enterprise: 'Enterprise',
    edu: 'Edu',
  };
  const lower = clean.toLowerCase();
  if (map[lower]) return map[lower];
  return clean;
}

function windowOrder(windowKind) {
  if (windowKind === '5h') return 0;
  if (windowKind === 'weekly') return 1;
  return 2;
}

function classifyWindowDuration(mins, fallbackId = '') {
  const m = Number(mins);
  if (Number.isFinite(m) && m > 0) {
    if (m >= 240 && m <= 360) return { windowKind: '5h', windowDurationMins: Math.round(m) };
    if (m >= 8640 && m <= 11520) return { windowKind: 'weekly', windowDurationMins: Math.round(m) };
    return { windowKind: 'custom', windowDurationMins: Math.round(m) };
  }
  const lower = String(fallbackId || '').toLowerCase();
  if (lower.includes('5h') || lower === 'primary') return { windowKind: '5h', windowDurationMins: 300 };
  if (lower.includes('week') || lower === 'secondary') return { windowKind: 'weekly', windowDurationMins: 10080 };
  return { windowKind: 'custom', windowDurationMins: null };
}

function normalizeCodexWindow(win, id) {
  if (!win || typeof win !== 'object') return null;
  if (win.usedPercent === null || win.usedPercent === undefined || !Number.isFinite(Number(win.usedPercent))) {
    return null;
  }
  const usedPercent = clampPercent(win.usedPercent);
  const remainingPercent = 100 - usedPercent;
  const { windowKind, windowDurationMins } = classifyWindowDuration(win.windowDurationMins, id);
  // Codex returns a rolling default resetsAt even when 0% has been used; omit misleading countdowns at 100% remaining.
  const resetAt = usedPercent > 0 ? normalizeIsoTimestamp(win.resetsAt) : null;
  return {
    id,
    windowKind,
    windowDurationMins,
    remainingPercent,
    usedPercent,
    resetAt,
  };
}

function normalizeCodexBucketGroup(bucketId, snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const windows = [];
  const primary = normalizeCodexWindow(snapshot.primary, 'primary');
  const secondary = normalizeCodexWindow(snapshot.secondary, 'secondary');
  if (primary) windows.push(primary);
  if (secondary) windows.push(secondary);
  if (windows.length === 0) return null;
  windows.sort((a, b) => windowOrder(a.windowKind) - windowOrder(b.windowKind));

  const id = String(snapshot.limitId || bucketId || 'codex').trim() || 'codex';
  const rawName = String(snapshot.limitName || '').trim();
  const isDefaultCodex = id.toLowerCase() === 'codex' && !rawName;
  return {
    id,
    labelKey: isDefaultCodex ? 'quota.group.codex' : '',
    label: rawName || (isDefaultCodex ? 'Codex' : id),
    windows,
  };
}

export function normalizeCodexRateLimits(payload, prevSnapshot = null) {
  const fetchedAt = new Date().toISOString();
  if (!payload || typeof payload !== 'object') {
    return {
      engine: 'codex',
      status: 'unavailable',
      fetchedAt,
      plan: prevSnapshot?.plan || '',
      groups: [],
      credits: null,
      error: '',
    };
  }

  const root = payload.rateLimits && typeof payload.rateLimits === 'object' ? payload.rateLimits : null;
  const byId = payload.rateLimitsByLimitId && typeof payload.rateLimitsByLimitId === 'object'
    ? payload.rateLimitsByLimitId
    : null;

  const groups = [];
  if (byId && Object.keys(byId).length > 0) {
    const entries = Object.entries(byId).sort(([a], [b]) => {
      if (a.toLowerCase() === 'codex') return -1;
      if (b.toLowerCase() === 'codex') return 1;
      return a.localeCompare(b);
    });
    for (const [key, snap] of entries) {
      const group = normalizeCodexBucketGroup(key, snap);
      if (group) groups.push(group);
    }
  } else if (root) {
    const group = normalizeCodexBucketGroup(root.limitId || 'codex', root);
    if (group) groups.push(group);
  }

  const firstSnap = root || (byId ? Object.values(byId).find((v) => v && typeof v === 'object') : null);
  const plan = formatPlanLabel(firstSnap?.planType) || prevSnapshot?.plan || '';
  const rawCredits = firstSnap?.credits && typeof firstSnap.credits === 'object' ? firstSnap.credits : null;
  const resetCountRaw = payload.rateLimitResetCredits?.availableCount;
  const resetCreditsAvailable = Number.isFinite(Number(resetCountRaw))
    ? Math.max(0, Math.floor(Number(resetCountRaw)))
    : (prevSnapshot?.credits?.resetCreditsAvailable ?? 0);

  const credits = rawCredits || resetCreditsAvailable > 0
    ? {
        hasCredits: Boolean(rawCredits?.hasCredits),
        unlimited: Boolean(rawCredits?.unlimited),
        balance: rawCredits?.balance !== undefined && rawCredits?.balance !== null ? String(rawCredits.balance) : '',
        resetCreditsAvailable,
      }
    : null;

  if (groups.length === 0 && !credits?.hasCredits && !credits?.unlimited) {
    return {
      engine: 'codex',
      status: 'unavailable',
      fetchedAt,
      plan,
      groups: [],
      credits,
      error: '',
    };
  }

  return {
    engine: 'codex',
    status: 'ok',
    fetchedAt,
    plan,
    groups,
    credits,
    ordinaryUsageAllowed: typeof payload.ordinaryUsageAllowed === 'boolean'
      ? payload.ordinaryUsageAllowed
      : (prevSnapshot?.ordinaryUsageAllowed ?? true),
    error: '',
  };
}

export function mergeCodexRateLimitUpdate(prevSnapshot, params) {
  const snapshot = params?.rateLimits && typeof params.rateLimits === 'object' ? params.rateLimits : null;
  if (!snapshot) return prevSnapshot || null;
  const incomingGroup = normalizeCodexBucketGroup(snapshot.limitId || 'codex', snapshot);
  const fetchedAt = new Date().toISOString();

  const existingGroups = Array.isArray(prevSnapshot?.groups) ? prevSnapshot.groups.map((g) => ({ ...g })) : [];
  if (incomingGroup) {
    const idx = existingGroups.findIndex((g) => g.id === incomingGroup.id);
    if (idx >= 0) existingGroups[idx] = incomingGroup;
    else existingGroups.push(incomingGroup);
    existingGroups.sort((a, b) => {
      if (a.id.toLowerCase() === 'codex') return -1;
      if (b.id.toLowerCase() === 'codex') return 1;
      return a.id.localeCompare(b.id);
    });
  }

  const plan = formatPlanLabel(snapshot.planType) || prevSnapshot?.plan || '';
  const rawCredits = snapshot.credits && typeof snapshot.credits === 'object' ? snapshot.credits : null;
  const prevCredits = prevSnapshot?.credits || null;
  const credits = rawCredits || prevCredits
    ? {
        hasCredits: rawCredits ? Boolean(rawCredits.hasCredits) : Boolean(prevCredits?.hasCredits),
        unlimited: rawCredits ? Boolean(rawCredits.unlimited) : Boolean(prevCredits?.unlimited),
        balance: rawCredits?.balance !== undefined && rawCredits?.balance !== null
          ? String(rawCredits.balance)
          : (prevCredits?.balance || ''),
        resetCreditsAvailable: prevCredits?.resetCreditsAvailable ?? 0,
      }
    : null;

  if (existingGroups.length === 0) return prevSnapshot || null;
  return {
    engine: 'codex',
    status: 'ok',
    fetchedAt,
    plan,
    groups: existingGroups,
    credits,
    ordinaryUsageAllowed: prevSnapshot?.ordinaryUsageAllowed ?? true,
    error: '',
  };
}

function classifyAntigravityGroup(group) {
  const buckets = Array.isArray(group?.buckets) ? group.buckets : [];
  const ids = buckets.map((b) => String(b?.bucketId || '').toLowerCase());
  const title = String(group?.displayName || '').trim();
  const titleLower = title.toLowerCase();

  if (ids.some((id) => id.includes('gemini')) || titleLower.includes('gemini')) {
    return { id: 'gemini', labelKey: 'quota.group.gemini', label: title || 'Gemini', order: 0 };
  }
  if (ids.some((id) => id.includes('3p')) || titleLower.includes('claude') || titleLower.includes('gpt')) {
    return { id: 'thirdParty', labelKey: 'quota.group.thirdParty', label: title || 'Claude / GPT', order: 1 };
  }
  return {
    id: (ids[0] || titleLower.replace(/[^a-z0-9]+/g, '-') || 'other'),
    labelKey: '',
    label: title || 'Quota',
    order: 2,
  };
}

function normalizeAntigravityBucket(bucket) {
  if (!bucket || typeof bucket !== 'object') return null;
  const fracRaw = bucket.remainingFraction;
  if (fracRaw === null || fracRaw === undefined || !Number.isFinite(Number(fracRaw))) {
    return null;
  }
  const frac = Math.max(0, Math.min(1, Number(fracRaw)));
  const remainingPercent = clampPercent(frac * 100);
  const usedPercent = 100 - remainingPercent;
  const id = String(bucket.bucketId || bucket.window || 'quota').trim();
  const winRaw = String(bucket.window || id).toLowerCase();
  let windowKind = 'custom';
  let windowDurationMins = null;
  if (winRaw === '5h' || winRaw.includes('5h') || winRaw.includes('five')) {
    windowKind = '5h';
    windowDurationMins = 300;
  } else if (winRaw === 'weekly' || winRaw.includes('week') || winRaw.includes('7d')) {
    windowKind = 'weekly';
    windowDurationMins = 10080;
  }
  // Omit rolling reset timers on completely untouched (100% remaining) buckets.
  const resetAt = frac < 0.9995 ? normalizeIsoTimestamp(bucket.resetTime) : null;
  return {
    id,
    windowKind,
    windowDurationMins,
    remainingPercent,
    usedPercent,
    resetAt,
  };
}

export function normalizeAntigravityQuota({ summary = null, availableModels = null, loadCodeAssist = null } = {}) {
  const fetchedAt = new Date().toISOString();
  const plan = String(loadCodeAssist?.paidTier?.name || loadCodeAssist?.currentTier?.name || '').trim();
  const rawGroups = Array.isArray(summary?.groups) ? summary.groups : [];

  const groups = [];
  for (const rawGroup of rawGroups) {
    const meta = classifyAntigravityGroup(rawGroup);
    const windows = (Array.isArray(rawGroup?.buckets) ? rawGroup.buckets : [])
      .map(normalizeAntigravityBucket)
      .filter(Boolean)
      .sort((a, b) => windowOrder(a.windowKind) - windowOrder(b.windowKind));
    if (windows.length === 0) continue;
    groups.push({
      id: meta.id,
      labelKey: meta.labelKey,
      label: meta.label,
      windows,
      _order: meta.order,
    });
  }

  // Fallback: if retrieveUserQuotaSummary omitted Gemini buckets, aggregate from fetchAvailableModels.
  const hasGemini = groups.some((g) => g.id === 'gemini');
  const modelsMap = availableModels?.models && typeof availableModels.models === 'object'
    ? availableModels.models
    : null;
  if (!hasGemini && modelsMap) {
    let minFrac = null;
    let resetTime = null;
    for (const [modelId, info] of Object.entries(modelsMap)) {
      if (!/^gemini-/i.test(modelId) || info?.isInternal) continue;
      const q = info?.quotaInfo;
      if (!q || !Number.isFinite(Number(q.remainingFraction))) continue;
      const f = Math.max(0, Math.min(1, Number(q.remainingFraction)));
      if (minFrac === null || f < minFrac) {
        minFrac = f;
        resetTime = q.resetTime || null;
      }
    }
    if (minFrac !== null) {
      const remainingPercent = clampPercent(minFrac * 100);
      groups.push({
        id: 'gemini',
        labelKey: 'quota.group.gemini',
        label: 'Gemini',
        windows: [{
          id: 'gemini-5h',
          windowKind: '5h',
          windowDurationMins: 300,
          remainingPercent,
          usedPercent: 100 - remainingPercent,
          resetAt: minFrac < 0.9995 ? normalizeIsoTimestamp(resetTime) : null,
        }],
        _order: 0,
      });
    }
  }

  groups.sort((a, b) => a._order - b._order);
  const cleanGroups = groups.map(({ _order, ...rest }) => rest);

  if (cleanGroups.length === 0) {
    return {
      engine: 'antigravity',
      status: 'unavailable',
      fetchedAt,
      plan,
      groups: [],
      credits: null,
      error: '',
    };
  }

  return {
    engine: 'antigravity',
    status: 'ok',
    fetchedAt,
    plan,
    groups: cleanGroups,
    credits: null,
    error: '',
  };
}

export function parseAntigravityTokenFile(rawText, nowMs = Date.now()) {
  if (!rawText || typeof rawText !== 'string') return null;
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const tokenObj = parsed.token && typeof parsed.token === 'object' ? parsed.token : parsed;
  const accessToken = String(tokenObj.access_token || tokenObj.accessToken || '').trim();
  if (!accessToken) return null;
  const expiryIso = normalizeIsoTimestamp(tokenObj.expiry || tokenObj.expires_at || tokenObj.expiresAt);
  const expiryMs = expiryIso ? Date.parse(expiryIso) : null;
  const isExpired = expiryMs !== null ? expiryMs <= nowMs + 60_000 : false;
  return {
    accessToken,
    expiryIso,
    isExpired,
  };
}

export function resolveHostProxyConfig(hostEnv = {}, processEnv = process.env) {
  const pick = (env, keys) => {
    if (!env || typeof env !== 'object') return '';
    for (const k of keys) {
      const v = env[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  };
  const proxyKeys = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'];
  const noProxyKeys = ['NO_PROXY', 'no_proxy'];
  const proxyUrl = pick(hostEnv, proxyKeys) || pick(processEnv, proxyKeys);
  const noProxy = pick(hostEnv, noProxyKeys) || pick(processEnv, noProxyKeys);
  return { proxyUrl, noProxy };
}

export function shouldBypassProxy(hostname, noProxy) {
  const host = String(hostname || '').trim().toLowerCase();
  const list = String(noProxy || '').trim();
  if (!host || !list) return false;
  for (const rawEntry of list.split(',')) {
    const entry = rawEntry.trim().toLowerCase();
    if (!entry) continue;
    if (entry === '*') return true;
    const withoutPort = entry.replace(/:\d+$/, '');
    const clean = withoutPort.startsWith('.') ? withoutPort.slice(1) : withoutPort;
    if (!clean) continue;
    if (host === clean || host.endsWith(`.${clean}`)) return true;
  }
  return false;
}

export function httpsPostJson(urlString, body, headers = {}, { proxyUrl = '', noProxy = '', timeoutMs = 15000, signal = null } = {}) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(urlString);
    } catch {
      reject(new Error('Invalid quota endpoint URL'));
      return;
    }
    if (
      target.protocol !== 'https:' ||
      (target.port && target.port !== '443') ||
      !ALLOWED_QUOTA_HOSTS.has(target.hostname.toLowerCase())
    ) {
      reject(new Error('Blocked disallowed quota endpoint'));
      return;
    }
    if (signal?.aborted) {
      reject(new Error('Quota request aborted'));
      return;
    }

    const payload = Buffer.from(JSON.stringify(body ?? {}), 'utf8');
    const reqHeaders = {
      'content-type': 'application/json',
      'content-length': String(payload.length),
      ...headers,
    };

    let settled = false;
    let timer = null;
    let activeReq = null;
    let activeProxyReq = null;
    let activeTunnelSocket = null;
    let activeTlsSocket = null;
    let activeAgent = null;

    const onAbort = () => fail(new Error('Quota request aborted'));

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal && typeof signal.removeEventListener === 'function') {
        try { signal.removeEventListener('abort', onAbort); } catch {}
      }
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      try { activeReq?.destroy(); } catch {}
      try { activeProxyReq?.destroy(); } catch {}
      try { activeTlsSocket?.destroy(); } catch {}
      try { activeTunnelSocket?.destroy(); } catch {}
      try { activeAgent?.destroy(); } catch {}
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const succeed = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      try { activeAgent?.destroy(); } catch {}
      resolve(result);
    };

    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    timer = setTimeout(() => {
      fail(new Error(`Quota request timed out after ${timeoutMs}ms`));
    }, Math.max(1000, timeoutMs));
    timer.unref?.();

    const sendHttps = (tunnelSocket = null) => {
      if (settled) {
        try { tunnelSocket?.destroy(); } catch {}
        return;
      }
      const port = target.port ? Number(target.port) : 443;
      let agent;
      if (tunnelSocket) {
        agent = new https.Agent({ keepAlive: false });
        activeAgent = agent;
        agent.createConnection = () => {
          const tlsSocket = tls.connect({
            socket: tunnelSocket,
            servername: target.hostname,
          });
          activeTlsSocket = tlsSocket;
          return tlsSocket;
        };
      }
      const options = {
        protocol: 'https:',
        hostname: target.hostname,
        port,
        path: `${target.pathname}${target.search}`,
        method: 'POST',
        headers: { ...reqHeaders, connection: 'close' },
        ...(agent ? { agent } : {}),
      };
      const req = https.request(options, (res) => {
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > MAX_HTTP_RESPONSE_BYTES) {
            fail(new Error('Quota response exceeded size limit'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks, total).toString('utf8');
          let json = null;
          if (text.trim()) {
            try { json = JSON.parse(text); } catch {}
          }
          succeed({ status: res.statusCode || 0, json, text: text.slice(0, 500) });
        });
        res.on('error', fail);
      });
      activeReq = req;
      req.on('error', fail);
      req.end(payload);
    };

    const effectiveProxy = proxyUrl && !shouldBypassProxy(target.hostname, noProxy) ? proxyUrl : '';
    if (!effectiveProxy) {
      sendHttps(null);
      return;
    }

    let proxy;
    try {
      proxy = new URL(effectiveProxy);
    } catch {
      fail(new Error('Invalid proxy URL'));
      return;
    }
    if (proxy.protocol !== 'http:' && proxy.protocol !== 'https:') {
      fail(new Error(`Unsupported proxy protocol for quota fetch: ${proxy.protocol}`));
      return;
    }

    const proxyHeaders = {
      host: `${target.hostname}:${target.port || 443}`,
    };
    if (proxy.username || proxy.password) {
      const safeDecode = (val) => {
        try { return decodeURIComponent(val); } catch { return val; }
      };
      const creds = `${safeDecode(proxy.username)}:${safeDecode(proxy.password)}`;
      proxyHeaders['proxy-authorization'] = `Basic ${Buffer.from(creds, 'utf8').toString('base64')}`;
    }

    const transport = proxy.protocol === 'https:' ? https : http;
    const proxyReq = transport.request({
      hostname: proxy.hostname,
      port: proxy.port ? Number(proxy.port) : (proxy.protocol === 'https:' ? 443 : 80),
      method: 'CONNECT',
      path: `${target.hostname}:${target.port || 443}`,
      headers: proxyHeaders,
    });
    activeProxyReq = proxyReq;
    proxyReq.on('connect', (proxyRes, socket, head) => {
      if (settled) {
        try { socket?.destroy(); } catch {}
        return;
      }
      activeTunnelSocket = socket;
      socket.on('error', fail);
      if (proxyRes.statusCode !== 200) {
        fail(new Error(`Proxy CONNECT failed (HTTP ${proxyRes.statusCode})`));
        return;
      }
      if (head && head.length > 0) socket.unshift(head);
      sendHttps(socket);
    });
    proxyReq.on('error', () => fail(new Error('Proxy connection failed')));
    proxyReq.end();
  });
}

function readLocalAntigravityToken(authDir, nowMs = Date.now()) {
  if (!authDir) return null;
  const candidates = [
    path.join(authDir, APP_DATA_DIR_NAME, 'antigravity-oauth-token'),
    path.join(authDir, APP_DATA_DIR_NAME, 'acp_token.json'),
  ];
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const parsed = parseAntigravityTokenFile(fs.readFileSync(file, 'utf8'), nowMs);
      if (parsed) return parsed;
    } catch {}
  }
  return null;
}

export class QuotaManager {
  constructor({
    store,
    hostRunner,
    authManager,
    antigravity,
    codex,
    logger = console,
    httpPost = httpsPostJson,
    ttlMs = DEFAULT_QUOTA_TTL_MS,
  } = {}) {
    this.store = store;
    this.hostRunner = hostRunner;
    this.authManager = authManager;
    this.antigravity = antigravity;
    this.codex = codex;
    this.logger = logger;
    this.httpPost = httpPost;
    this.ttlMs = ttlMs;

    this.cache = new Map(); // `${hostId}:${engine}` -> { snapshot, fetchedAtMs }
    this.inFlight = new Map(); // `${hostId}:${engine}` -> Promise<snapshot>
    this.projectCache = new Map(); // `${hostId}:${authDir}` -> { project, loadCodeAssist, fetchedAtMs }
    this.epochs = new Map(); // `${hostId}:${engine}` -> monotonic generation counter
    this.activeAbortControllers = new Set();
    this._disposed = false;
  }

  _key(hostId, engine) {
    return `${String(hostId || 'local')}:${String(engine || '')}`;
  }

  _epoch(key) {
    return this.epochs.get(key) || 0;
  }

  _bumpEpoch(key) {
    const next = (this.epochs.get(key) || 0) + 1;
    this.epochs.set(key, next);
    return next;
  }

  getCached(hostId, engine) {
    const entry = this.cache.get(this._key(hostId, engine));
    return entry ? entry.snapshot : null;
  }

  getHostQuotas(hostId) {
    return {
      antigravity: this.getCached(hostId, 'antigravity'),
      codex: this.getCached(hostId, 'codex'),
    };
  }

  clearHost(hostId, engine = null) {
    const hid = String(hostId || '');
    if (!hid) return;
    const engines = engine ? [engine] : ['antigravity', 'codex'];
    for (const eng of engines) {
      const key = this._key(hid, eng);
      this._bumpEpoch(key);
      this.cache.delete(key);
      this.inFlight.delete(key);
    }
    if (!engine || engine === 'antigravity') {
      for (const k of [...this.projectCache.keys()]) {
        if (k.startsWith(`${hid}:`)) this.projectCache.delete(k);
      }
    }
  }

  ingestCodexNotification(hostId, params) {
    if (this._disposed || !hostId) return null;
    const key = this._key(hostId, 'codex');
    const prev = this.cache.get(key)?.snapshot || null;
    const merged = mergeCodexRateLimitUpdate(prev, params);
    if (merged) {
      this.cache.set(key, { snapshot: merged, fetchedAtMs: Date.now() });
    }
    return merged;
  }

  async refreshHostEngine(host, engine, { force = false } = {}) {
    if (this._disposed || !host?.id || (engine !== 'codex' && engine !== 'antigravity')) {
      return null;
    }
    const key = this._key(host.id, engine);

    if (!this.authManager?.isAuthorizedForRun?.(host, engine)) {
      this._bumpEpoch(key);
      this.cache.delete(key);
      this.inFlight.delete(key);
      return {
        engine,
        status: 'unauthenticated',
        fetchedAt: new Date().toISOString(),
        plan: '',
        groups: [],
        credits: null,
        error: '',
      };
    }

    const existing = this.cache.get(key);
    if (!force && existing && existing.snapshot?.status === 'ok' && (Date.now() - existing.fetchedAtMs) < this.ttlMs) {
      return existing.snapshot;
    }

    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const startEpoch = this._epoch(key);
    const isStillValid = () => !this._disposed && this._epoch(key) === startEpoch;
    const ac = new AbortController();
    this.activeAbortControllers.add(ac);

    const task = (async () => {
      try {
        const snapshot = engine === 'codex'
          ? await this._fetchCodexQuota(host, existing?.snapshot || null)
          : await this._fetchAntigravityQuota(host, { isStillValid, signal: ac.signal });
        if (isStillValid() && snapshot) {
          this.cache.set(key, { snapshot, fetchedAtMs: Date.now() });
        }
        return snapshot;
      } catch (err) {
        const message = String(err?.message || err || 'Quota fetch failed').slice(0, 220);
        if (!this._disposed) {
          this.logger?.warn?.(`[dsh-agent-bridge] quota fetch failed for ${host.id}:${engine}: ${message}`);
        }
        const fallback = existing?.snapshot?.status === 'ok'
          ? { ...existing.snapshot, stale: true, error: message }
          : {
              engine,
              status: 'error',
              fetchedAt: new Date().toISOString(),
              plan: existing?.snapshot?.plan || '',
              groups: [],
              credits: null,
              error: message,
            };
        if (isStillValid()) {
          this.cache.set(key, { snapshot: fallback, fetchedAtMs: Date.now() });
        }
        return fallback;
      } finally {
        this.activeAbortControllers.delete(ac);
      }
    })();

    this.inFlight.set(key, task);
    try {
      return await task;
    } finally {
      if (this.inFlight.get(key) === task) this.inFlight.delete(key);
    }
  }

  async refreshHost(host, { engines = ['antigravity', 'codex'], force = false } = {}) {
    if (!host?.id) return { antigravity: null, codex: null };
    const requested = [...new Set(engines)].filter((e) => e === 'antigravity' || e === 'codex');
    const results = {};
    await Promise.all(
      requested.map(async (engine) => {
        if (!this.store?.getEngineConfig?.(engine)?.enabled) {
          results[engine] = this.getCached(host.id, engine);
          return;
        }
        if (!this.authManager?.isAuthorizedForRun?.(host, engine)) {
          this.cache.delete(this._key(host.id, engine));
          results[engine] = null;
          return;
        }
        results[engine] = await this.refreshHostEngine(host, engine, { force });
      })
    );
    return {
      antigravity: Object.hasOwn(results, 'antigravity') ? results.antigravity : this.getCached(host.id, 'antigravity'),
      codex: Object.hasOwn(results, 'codex') ? results.codex : this.getCached(host.id, 'codex'),
    };
  }

  async _fetchCodexQuota(host, prevSnapshot = null) {
    if (typeof this.codex?.readHostRateLimits !== 'function') {
      return {
        engine: 'codex',
        status: 'unavailable',
        fetchedAt: new Date().toISOString(),
        plan: prevSnapshot?.plan || '',
        groups: [],
        credits: null,
        error: '',
      };
    }
    const payload = await this.codex.readHostRateLimits(host);
    return normalizeCodexRateLimits(payload, prevSnapshot);
  }

  async _fetchAntigravityQuota(host, { isStillValid = () => !this._disposed, signal = null } = {}) {
    const authDir = this.store?.getAuthDirForHost?.(host, 'antigravity');
    if (!authDir) {
      return {
        engine: 'antigravity',
        status: 'unauthenticated',
        fetchedAt: new Date().toISOString(),
        plan: '',
        groups: [],
        credits: null,
        error: '',
      };
    }

    if (host.type === 'ssh') {
      return this._fetchRemoteAntigravityQuota(host, authDir);
    }
    return this._fetchLocalAntigravityQuota(host, authDir, { isStillValid, signal });
  }

  async _fetchRemoteAntigravityQuota(host, authDir) {
    if (typeof this.hostRunner?.fetchRemoteAntigravityQuota !== 'function') {
      return {
        engine: 'antigravity',
        status: 'unavailable',
        fetchedAt: new Date().toISOString(),
        plan: '',
        groups: [],
        credits: null,
        error: '',
      };
    }
    let res = await this.hostRunner.fetchRemoteAntigravityQuota({ host, authDir, timeoutMs: 25000 });
    if (res?.needsRefresh && typeof this.antigravity?.refreshHostToken === 'function') {
      await this.antigravity.refreshHostToken(host);
      res = await this.hostRunner.fetchRemoteAntigravityQuota({ host, authDir, timeoutMs: 25000 });
    }
    if (res?.unauthenticated) {
      return {
        engine: 'antigravity',
        status: 'unauthenticated',
        fetchedAt: new Date().toISOString(),
        plan: '',
        groups: [],
        credits: null,
        error: '',
      };
    }
    if (!res?.ok) {
      throw new Error(res?.error || 'Remote Antigravity quota query failed');
    }
    return normalizeAntigravityQuota({
      summary: res.summary || null,
      availableModels: res.availableModels || null,
      loadCodeAssist: res.loadCodeAssist || null,
    });
  }

  async _fetchLocalAntigravityQuota(host, authDir, { isStillValid = () => !this._disposed, signal = null } = {}) {
    let tokenInfo = readLocalAntigravityToken(authDir);
    let refreshedOnce = false;
    if ((!tokenInfo || tokenInfo.isExpired) && typeof this.antigravity?.refreshHostToken === 'function') {
      refreshedOnce = true;
      await this.antigravity.refreshHostToken(host);
      tokenInfo = readLocalAntigravityToken(authDir);
    }
    if (!tokenInfo?.accessToken) {
      return {
        engine: 'antigravity',
        status: 'unauthenticated',
        fetchedAt: new Date().toISOString(),
        plan: '',
        groups: [],
        credits: null,
        error: '',
      };
    }

    const proxyOpts = resolveHostProxyConfig(host.env);
    const callCloudCode = async (endpointPath, body, accessToken) => {
      return this.httpPost(
        `${CLOUD_CODE_ENDPOINT}${endpointPath}`,
        body,
        {
          authorization: `Bearer ${accessToken}`,
          'user-agent': CLOUD_CODE_USER_AGENT,
        },
        { ...proxyOpts, timeoutMs: 15000, signal }
      );
    };

    const runQuery = async (accessToken) => {
      const pKey = `${host.id}:${authDir}`;
      let projEntry = this.projectCache.get(pKey);
      if (!projEntry || (Date.now() - projEntry.fetchedAtMs) >= PROJECT_CACHE_TTL_MS) {
        const lcRes = await callCloudCode('/v1internal:loadCodeAssist', { metadata: { ideType: 'ANTIGRAVITY' } }, accessToken);
        if (lcRes.status === 401) return { unauthorized: true };
        if (lcRes.status >= 200 && lcRes.status < 300 && lcRes.json && typeof lcRes.json === 'object') {
          projEntry = {
            project: typeof lcRes.json.cloudaicompanionProject === 'string' ? lcRes.json.cloudaicompanionProject : '',
            loadCodeAssist: {
              paidTier: lcRes.json.paidTier ? { name: lcRes.json.paidTier.name || '' } : null,
              currentTier: lcRes.json.currentTier ? { name: lcRes.json.currentTier.name || '' } : null,
            },
            fetchedAtMs: Date.now(),
          };
          if (isStillValid()) {
            this.projectCache.set(pKey, projEntry);
          }
        }
      }

      const projectBody = projEntry?.project ? { project: projEntry.project } : {};
      const sumRes = await callCloudCode('/v1internal:retrieveUserQuotaSummary', projectBody, accessToken);
      if (sumRes.status === 401) return { unauthorized: true };
      if (sumRes.status < 200 || sumRes.status >= 300) {
        throw new Error(`Cloud Code quota API returned HTTP ${sumRes.status}`);
      }

      const summary = sumRes.json && typeof sumRes.json === 'object' ? sumRes.json : null;
      const prelim = normalizeAntigravityQuota({
        summary,
        loadCodeAssist: projEntry?.loadCodeAssist || null,
      });

      let availableModels = null;
      if (!prelim.groups.some((g) => g.id === 'gemini')) {
        try {
          const modRes = await callCloudCode('/v1internal:fetchAvailableModels', projectBody, accessToken);
          if (modRes.status >= 200 && modRes.status < 300 && modRes.json && typeof modRes.json === 'object') {
            availableModels = modRes.json;
          }
        } catch {}
      }

      return {
        unauthorized: false,
        snapshot: normalizeAntigravityQuota({
          summary,
          availableModels,
          loadCodeAssist: projEntry?.loadCodeAssist || null,
        }),
      };
    };

    let result = await runQuery(tokenInfo.accessToken);
    if (result.unauthorized && !refreshedOnce && typeof this.antigravity?.refreshHostToken === 'function') {
      await this.antigravity.refreshHostToken(host);
      tokenInfo = readLocalAntigravityToken(authDir);
      if (tokenInfo?.accessToken) {
        result = await runQuery(tokenInfo.accessToken);
      }
    }
    if (result.unauthorized) {
      throw new Error('Antigravity OAuth token expired or unauthorized (HTTP 401)');
    }
    return result.snapshot;
  }

  dispose() {
    this._disposed = true;
    for (const ac of this.activeAbortControllers) {
      try { ac.abort(); } catch {}
    }
    this.activeAbortControllers.clear();
    this.cache.clear();
    this.inFlight.clear();
    this.projectCache.clear();
    this.epochs.clear();
  }
}
