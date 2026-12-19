import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { validateMcpToolArgs } from '../mcp-tools.js';

export function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function readRequestBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text.trim() ? JSON.parse(text) : {});
      } catch (err) {
        reject(new Error(`Invalid JSON body: ${err?.message || err}`));
      }
    });
    req.on('error', reject);
  });
}

export function allocateRemoteTunnelPort(remotePorts, token, hostId, engine = 'antigravity', { rotate = false } = {}) {
  if (!hostId || hostId === 'local') return 0;
  const eng = String(engine || 'antigravity').trim().toLowerCase() || 'antigravity';
  const key = `${hostId}:${eng}`;
  const current = remotePorts.get(key);
  if (current && !rotate) return current;

  // Track bridge allocations locally. OpenSSH validates the remote bind.
  const usedPorts = new Set(remotePorts.values());
  const hash = crypto.createHash('sha256').update(`${key}:${token.slice(0, 8)}`).digest();
  const start = rotate ? crypto.randomInt(5700) : hash.readUInt16BE(0) % 5700;
  for (let offset = 0; offset < 5700; offset++) {
    const port = 43200 + ((start + offset) % 5700);
    if (usedPorts.has(port)) continue;
    remotePorts.set(key, port);
    return port;
  }
  throw new Error('No SSH reverse forwarding ports available');
}

export function resolveRuntimeFilePath(store) {
  if (typeof store?.getBridgeRuntimeFile === 'function') {
    return store.getBridgeRuntimeFile();
  }
  const base = store?.dataDir || path.join(os.tmpdir(), 'dsh-agent-bridge');
  return path.join(base, 'runtime', 'bridge-endpoint.json');
}

export function writeLocalRuntimeFile({ runtimeFile, url, token, instanceNonce, logger }) {
  try {
    fs.mkdirSync(path.dirname(runtimeFile), { recursive: true });
    const payload = JSON.stringify(
      {
        url,
        token,
        pid: process.pid,
        instanceNonce,
        updatedAt: new Date().toISOString(),
      },
      null,
      2
    ) + '\n';
    const tmp = `${runtimeFile}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
    try {
      fs.renameSync(tmp, runtimeFile);
    } catch {
      fs.writeFileSync(runtimeFile, payload, { encoding: 'utf8', mode: 0o600 });
      try { fs.unlinkSync(tmp); } catch {}
    }
    try { fs.chmodSync(runtimeFile, 0o600); } catch {}
    return true;
  } catch (err) {
    logger?.warn?.('[dsh-agent-bridge] Failed to write bridge runtime endpoint file:', err);
    return false;
  }
}

export function removeLocalRuntimeFile({ runtimeFile, instanceNonce }) {
  try {
    if (!fs.existsSync(runtimeFile)) return;
    const parsed = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
    if (parsed?.pid === process.pid && parsed?.instanceNonce === instanceNonce) {
      fs.unlinkSync(runtimeFile);
    }
  } catch {}
}

export function issueHostToken(token, hostId) {
  const hid = String(hostId || '').trim();
  if (!hid || hid === 'local') return token;
  const hidB64 = Buffer.from(hid, 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', token)
    .update(`v1h.${hidB64}`)
    .digest('hex');
  return `v1h.${hidB64}.${sig}`;
}

export function issueSessionToken(token, parentSessionId, hostId = 'local') {
  const sid = String(parentSessionId || '').trim();
  const hid = String(hostId || 'local').trim() || 'local';
  if (!sid) return token;
  const sidB64 = Buffer.from(sid, 'utf8').toString('base64url');
  const hidB64 = Buffer.from(hid, 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', token)
    .update(`v1.${sidB64}.${hidB64}`)
    .digest('hex');
  return `v1.${sidB64}.${hidB64}.${sig}`;
}

export function verifyAuthHeader(token, authHeader) {
  const raw = String(authHeader || '').trim();
  if (!raw.startsWith('Bearer ')) return { ok: false };
  const presented = raw.slice(7).trim();
  if (!presented) return { ok: false };

  if (timingSafeEqualStr(presented, token)) {
    return { ok: true, kind: 'runtime', boundParentSessionId: '', boundHostId: '' };
  }

  if (presented.startsWith('v1h.')) {
    const parts = presented.split('.');
    if (parts.length === 3) {
      const [, hidB64, sig] = parts;
      const expectedSig = crypto
        .createHmac('sha256', token)
        .update(`v1h.${hidB64}`)
        .digest('hex');
      if (timingSafeEqualStr(sig, expectedSig)) {
        try {
          const boundHostId = Buffer.from(hidB64, 'base64url').toString('utf8');
          if (boundHostId) {
            return { ok: true, kind: 'host', boundParentSessionId: '', boundHostId };
          }
        } catch {}
      }
    }
    return { ok: false };
  }

  if (presented.startsWith('v1.')) {
    const parts = presented.split('.');
    if (parts.length === 4) {
      const [, sidB64, hidB64, sig] = parts;
      const expectedSig = crypto
        .createHmac('sha256', token)
        .update(`v1.${sidB64}.${hidB64}`)
        .digest('hex');
      if (timingSafeEqualStr(sig, expectedSig)) {
        try {
          const boundParentSessionId = Buffer.from(sidB64, 'base64url').toString('utf8');
          const boundHostId = Buffer.from(hidB64, 'base64url').toString('utf8');
          if (boundParentSessionId) {
            return { ok: true, kind: 'session', boundParentSessionId, boundHostId };
          }
        } catch {}
      }
    }
  }
  return { ok: false };
}

export async function ensureLoopbackServerListening(bridge) {
  if (bridge._disposed) throw new Error('SubagentBridge disposed');
  if (bridge.server && bridge.port > 0) return bridge.port;
  if (bridge.listenPromise) return bridge.listenPromise;
  const server = http.createServer((req, res) => {
    bridge._handleHttpRequest(req, res).catch((err) => {
      bridge.logger?.warn?.('[dsh-agent-bridge] SubagentBridge HTTP error:', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
      }
    });
  });
  bridge.server = server;

  bridge.listenPromise = new Promise((resolve, reject) => {
    const onClose = () => reject(new Error('SubagentBridge closed before listening'));
    server.once('close', onClose);
    server.once('error', reject);
    if (bridge._disposed) {
      server.close();
      return;
    }
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('close', onClose);
      if (bridge._disposed || bridge.server !== server) {
        server.close();
        reject(new Error('SubagentBridge disposed'));
        return;
      }
      const addr = server.address();
      bridge.port = typeof addr === 'object' && addr ? addr.port : 0;
      bridge._writeLocalRuntimeFile();
      server.unref?.();
      resolve(bridge.port);
    });
  }).catch((err) => {
    if (bridge.server === server) {
      bridge.server = null;
      bridge.listenPromise = null;
    }
    throw err;
  });
  return bridge.listenPromise;
}

export async function closeLoopbackServer(server) {
  if (!server) return;
  await new Promise((resolve) => {
    try {
      server.close(() => resolve());
      server.closeAllConnections?.();
    } catch {
      resolve();
    }
  });
}

export async function handleBridgeHttpRequest(bridge, req, res) {
  const sendJson = (status, data) => {
    if (res.destroyed) return;
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
  };

  const auth = bridge._verifyAuthHeader(req.headers?.authorization);
  if (!auth.ok) {
    sendJson(401, { ok: false, error: 'Unauthorized' });
    return;
  }

  if (req.method !== 'POST' || req.url !== '/rpc') {
    sendJson(404, { ok: false, error: 'Not found' });
    return;
  }

  const rpcAbort = new AbortController();
  const onFinish = () => res.off('close', onClose);
  const onClose = () => {
    res.off('finish', onFinish);
    if (!res.writableEnded) rpcAbort.abort();
  };
  res.once('close', onClose);
  res.once('finish', onFinish);

  let body;
  try {
    body = await readRequestBody(req);
  } catch (err) {
    sendJson(400, { ok: false, error: err?.message || 'Invalid body' });
    return;
  }

  const action = String(body?.action || '').trim();
  const tools = bridge.getEnabledMcpTools();
  if (action === 'tools/list') {
    sendJson(200, {
      ok: true,
      names: tools.map(({ name }) => name),
      tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    });
    return;
  }
  const tool = tools.find(({ name }) => name === action);
  if (!tool) {
    sendJson(403, { ok: false, error: `Bridge tool unavailable: ${action}` });
    return;
  }
  const args = body.args === undefined ? {} : body.args;
  if (tool._pluginTool) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      sendJson(400, { ok: false, error: `Invalid arguments for ${action}` });
      return;
    }
  } else if (!validateMcpToolArgs(tool, args)) {
    sendJson(400, { ok: false, error: `Invalid arguments for ${action}` });
    return;
  }
  const rawParentSessionId = String(body.parentSessionId || '').trim();
  const parentEngine = String(body.parentEngine || '').trim();
  const rawHostId = String(body.hostId || '').trim();
  if (auth.boundHostId && rawHostId && rawHostId !== auth.boundHostId) {
    sendJson(403, { ok: false, error: 'Token hostId mismatch' });
    return;
  }
  const hostId = auth.boundHostId || rawHostId || 'local';

  let parentSessionId = '';
  if (auth.kind === 'session') {
    if (rawParentSessionId && rawParentSessionId !== auth.boundParentSessionId) {
      sendJson(403, { ok: false, error: 'Session token mismatch for parentSessionId' });
      return;
    }
    parentSessionId = auth.boundParentSessionId;
  } else if (rawParentSessionId) {
    const explicitAgent = bridge.ctx?.agents?.get?.(rawParentSessionId);
    if (!explicitAgent || bridge.isChildSession(explicitAgent, rawParentSessionId)) {
      sendJson(403, { ok: false, error: 'Invalid or unauthorized parentSessionId' });
      return;
    }
    if (auth.boundHostId) {
      const route = bridge.resolveRouteForSession(rawParentSessionId, explicitAgent.session?.header?.cwd || '');
      if (!route?.ok || route.hostId !== auth.boundHostId) {
        sendJson(403, { ok: false, error: 'Host token cannot target session on another host' });
        return;
      }
    }
    parentSessionId = rawParentSessionId;
  } else {
    parentSessionId = await bridge._resolveSharedMcpParentSessionAsync({ parentEngine, hostId, action, args });
    if (!parentSessionId) {
      sendJson(403, { ok: false, error: '无法确认当前工具调用所属的活跃父会话，已拒绝执行。' });
      return;
    }
    if (auth.boundHostId) {
      const resolvedAgent = bridge.ctx?.agents?.get?.(parentSessionId);
      const route = resolvedAgent
        ? bridge.resolveRouteForSession(parentSessionId, resolvedAgent.session?.header?.cwd || '')
        : null;
      if (route && (!route.ok || route.hostId !== auth.boundHostId)) {
        sendJson(403, { ok: false, error: 'Host token cannot target session on another host' });
        return;
      }
    }
  }

  const activeTool = bridge.getEnabledMcpTools().find((t) => t.name === action);
  if (!activeTool) {
    sendJson(403, { ok: false, error: `Bridge tool unavailable: ${action}` });
    return;
  }
  try {
    let result;
    if (activeTool._pluginTool) {
      result = await bridge.pluginTools.executePluginTool(parentSessionId, action, args, { signal: rpcAbort.signal });
    } else if (action === 'dsh_list_targets') {
      result = await bridge.listTargets(parentSessionId);
    } else if (action === 'dsh_spawn_subagent') {
      result = await bridge.spawnSubagent(parentSessionId, args);
    } else if (action === 'dsh_wait_subagent') {
      result = await bridge.waitSubagents(parentSessionId, args);
    } else if (action === 'dsh_send_subagent_message') {
      result = await bridge.sendSubagentMessage(parentSessionId, args);
    } else if (action === 'dsh_list_subagents') {
      result = bridge.listSubagents(parentSessionId);
    } else if (action === 'dsh_schedule') {
      result = await bridge.automation.handleScheduleTool(parentSessionId, args, { signal: rpcAbort.signal });
    } else if (action === 'dsh_job') {
      result = await bridge.automation.handleJobTool(parentSessionId, args, { signal: rpcAbort.signal });
    } else {
      sendJson(400, { ok: false, error: `Unknown bridge action: ${action}` });
      return;
    }
    sendJson(200, result);
  } catch (err) {
    sendJson(200, { ok: false, error: err?.message || String(err) });
  }
}
