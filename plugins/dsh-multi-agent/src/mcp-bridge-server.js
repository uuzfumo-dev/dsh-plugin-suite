#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { PLUGIN_VERSION } from './version.js';
import { MCP_TOOLS } from './mcp-tools.js';

const RUNTIME_FILE = String(process.env.DSH_BRIDGE_RUNTIME_FILE || '').trim();
const STATIC_BRIDGE_URL = String(process.env.DSH_BRIDGE_URL || '').replace(/\/+$/, '');
const STATIC_BRIDGE_TOKEN = String(process.env.DSH_BRIDGE_TOKEN || '');
const PARENT_SESSION_ID = String(process.env.DSH_PARENT_SESSION_ID || '');
const PARENT_ENGINE = String(process.env.DSH_PARENT_ENGINE || '');
const HOST_ID = String(process.env.DSH_HOST_ID || '');

function expandHomePath(p) {
  if (!p) return '';
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

function resolveRuntimeEndpoint() {
  let url = STATIC_BRIDGE_URL;
  let token = STATIC_BRIDGE_TOKEN;
  const keepSessionToken = token.startsWith('v1.');
  if (RUNTIME_FILE) {
    try {
      const raw = fs.readFileSync(expandHomePath(RUNTIME_FILE), 'utf8');
      const parsed = JSON.parse(raw);
      if (typeof parsed?.url === 'string' && parsed.url.trim()) {
        url = parsed.url.trim().replace(/\/+$/, '');
      }
      if (!keepSessionToken && typeof parsed?.token === 'string' && parsed.token.trim()) {
        token = parsed.token.trim();
      }
    } catch {}
  }
  return { url, token };
}

function writeMessage(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function callBridgeOnce(action, args = {}) {
  return new Promise((resolve) => {
    const { url: bridgeUrl, token: bridgeToken } = resolveRuntimeEndpoint();
    if (!bridgeUrl) {
      resolve({
        retryable: true,
        result: { ok: false, error: 'DSH_BRIDGE_URL / DSH_BRIDGE_RUNTIME_FILE is not configured or DSH bridge is offline' },
      });
      return;
    }
    let parsedUrl;
    try {
      parsedUrl = new URL(`${bridgeUrl}/rpc`);
    } catch (err) {
      resolve({ retryable: false, result: { ok: false, error: `Invalid bridge URL: ${err?.message || err}` } });
      return;
    }

    const payload = Buffer.from(
      JSON.stringify({
        action,
        parentSessionId: PARENT_SESSION_ID,
        parentEngine: PARENT_ENGINE,
        hostId: HOST_ID,
        args,
      }),
      'utf8'
    );

    const timeoutSec = Number(args?.timeout_seconds);
    const effectiveWaitMs = Number.isFinite(timeoutSec) && timeoutSec > 0
      ? Math.min(120000, Math.max(10000, Math.round(timeoutSec * 1000)))
      : 90000;
    const timeoutMs = effectiveWaitMs + 25000;

    // Direct loopback `http.request` never uses HTTP_PROXY/HTTPS_PROXY
    const req = http.request(
      {
        hostname: parsedUrl.hostname || '127.0.0.1',
        port: Number(parsedUrl.port || 80),
        path: parsedUrl.pathname || '/rpc',
        method: 'POST',
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'content-length': String(payload.length),
          authorization: `Bearer ${bridgeToken}`,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8').trim();
          try {
            resolve({
              retryable: false,
              result: text ? JSON.parse(text) : { ok: res.statusCode >= 200 && res.statusCode < 300 },
            });
          } catch {
            resolve({
              retryable: false,
              result: { ok: false, error: `Bridge HTTP ${res.statusCode}: ${text.slice(0, 300)}` },
            });
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Bridge RPC request timed out'));
    });
    req.on('error', (err) => {
      const code = String(err?.code || '');
      const retryable = code === 'ECONNREFUSED';
      resolve({
        retryable,
        result: { ok: false, error: `Bridge connection failed: ${err?.message || err}` },
      });
    });
    req.end(payload);
  });
}

async function callBridge(action, args = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const out = await callBridgeOnce(action, args);
    if (!out.retryable || attempt === 2) {
      return out.result;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return { ok: false, error: 'Bridge connection failed' };
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const id = msg.id;
  if (id === undefined || id === null) return; // JSON-RPC notification

  const method = String(msg.method || '');
  const params = msg.params && typeof msg.params === 'object' ? msg.params : {};

  if (method === 'server/discover' || method === 'ping') {
    writeMessage({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'initialize') {
    writeMessage({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params.protocolVersion || '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'dsh-subagents', version: PLUGIN_VERSION },
      },
    });
    return;
  }

  if (method === 'tools/list') {
    const result = await callBridge('tools/list');
    const tools = Array.isArray(result?.tools)
      ? result.tools
      : MCP_TOOLS.filter(({ name }) => result.names?.includes(name));
    writeMessage({ jsonrpc: '2.0', id, result: { tools } });
    return;
  }

  if (method === 'resources/list') {
    writeMessage({ jsonrpc: '2.0', id, result: { resources: [] } });
    return;
  }

  if (method === 'prompts/list') {
    writeMessage({ jsonrpc: '2.0', id, result: { prompts: [] } });
    return;
  }

  if (method === 'tools/call') {
    const toolName = String(params.name || '');
    const toolArgs = params.arguments === undefined ? {} : params.arguments;
    const res = await callBridge(toolName, toolArgs);
    writeMessage({
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        isError: !res?.ok,
      },
    });
    return;
  }

  writeMessage({ jsonrpc: '2.0', id, result: {} });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return;
  }
  handleMessage(parsed).catch((err) => {
    if (parsed?.id !== undefined) {
      writeMessage({
        jsonrpc: '2.0',
        id: parsed.id,
        error: { code: -32000, message: err?.message || String(err) },
      });
    }
  });
});
