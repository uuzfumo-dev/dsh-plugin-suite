import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REMOTE_RUNTIME_FILENAME,
  isElectronExecutable,
  posixPathExpr,
  resolveLocalNodeBinary,
} from '../host-runner.js';
import { PLUGIN_VERSION } from '../version.js';
import { MCP_TOOLS } from '../mcp-tools.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const LOCAL_MCP_BRIDGE_SCRIPT = path.resolve(__dirname, '..', 'mcp-bridge-server.js');
export const REMOTE_MCP_BRIDGE_FILENAME = 'dsh-mcp-bridge.py';
const MCP_TOOLS_JSON_B64 = Buffer.from(JSON.stringify(MCP_TOOLS), 'utf8').toString('base64');

/**
 * Self-contained zero-dependency Python 3 stdio MCP server staged into remote SSH
 * isolated auth directories so remote `agy acp` / `codex app-server` can invoke
 * DSH's native `ctx.subagents` back through an SSH `-R` loopback reverse tunnel.
 */
export const REMOTE_PYTHON_MCP_BRIDGE_SOURCE = `#!/usr/bin/env python3
import base64
import errno
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request

RUNTIME_FILE = os.environ.get("DSH_BRIDGE_RUNTIME_FILE", "").strip()
STATIC_BRIDGE_URL = os.environ.get("DSH_BRIDGE_URL", "").rstrip("/")
STATIC_BRIDGE_TOKEN = os.environ.get("DSH_BRIDGE_TOKEN", "")
PARENT_SESSION_ID = os.environ.get("DSH_PARENT_SESSION_ID", "")
PARENT_ENGINE = os.environ.get("DSH_PARENT_ENGINE", "")
HOST_ID = os.environ.get("DSH_HOST_ID", "")

NO_PROXY_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
WRITE_LOCK = threading.Lock()
TOOLS = json.loads(base64.b64decode("${MCP_TOOLS_JSON_B64}").decode("utf-8"))


def resolve_runtime_endpoint():
    url = STATIC_BRIDGE_URL
    token = STATIC_BRIDGE_TOKEN
    keep_session_token = token.startswith("v1.")
    if RUNTIME_FILE:
        try:
            with open(os.path.expanduser(RUNTIME_FILE), "r", encoding="utf-8") as fh:
                data = json.load(fh)
            if isinstance(data, dict):
                u = str(data.get("url") or "").strip().rstrip("/")
                t = str(data.get("token") or "").strip()
                if u:
                    url = u
                if not keep_session_token and t:
                    token = t
        except Exception:
            pass
    return url, token


def call_bridge(action, args):
    timeout_s = 115
    try:
        t = (args or {}).get("timeout_seconds")
        if isinstance(t, (int, float)) and t > 0:
            timeout_s = min(145, max(30, min(120, int(t)) + 25))
    except Exception:
        pass

    last_err = "DSH_BRIDGE_URL / DSH_BRIDGE_RUNTIME_FILE is not configured"
    for attempt in range(3):
        bridge_url, bridge_token = resolve_runtime_endpoint()
        if not bridge_url:
            last_err = "DSH_BRIDGE_URL / DSH_BRIDGE_RUNTIME_FILE is not configured"
            if attempt < 2:
                time.sleep(0.15)
                continue
            return {"ok": False, "error": last_err}
        payload = json.dumps(
            {
                "action": action,
                "parentSessionId": PARENT_SESSION_ID,
                "parentEngine": PARENT_ENGINE,
                "hostId": HOST_ID,
                "args": args,
            }
        ).encode("utf-8")
        req = urllib.request.Request(
            bridge_url + "/rpc",
            data=payload,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "Authorization": "Bearer " + bridge_token,
            },
        )
        try:
            with NO_PROXY_OPENER.open(req, timeout=timeout_s) as resp:
                raw = resp.read().decode("utf-8", "replace")
                return json.loads(raw) if raw.strip() else {"ok": True}
        except urllib.error.HTTPError as e:
            body = ""
            try:
                body = e.read().decode("utf-8", "replace")
            except Exception:
                pass
            try:
                return json.loads(body)
            except Exception:
                return {"ok": False, "error": f"Bridge HTTP {e.code}: {body[:300]}"}
        except Exception as e:
            last_err = f"Bridge connection failed: {e}"
            if attempt < 2 and getattr(getattr(e, "reason", e), "errno", None) == errno.ECONNREFUSED:
                time.sleep(0.15)
                continue
            return {"ok": False, "error": last_err}
    return {"ok": False, "error": last_err}


def write_msg(obj):
    data = json.dumps(obj, ensure_ascii=False) + "\\n"
    with WRITE_LOCK:
        sys.stdout.write(data)
        sys.stdout.flush()


def handle_tool_call(msg_id, tool_name, tool_args):
    try:
        res = call_bridge(tool_name, tool_args)
        is_err = not bool(res.get("ok", False))
        text = json.dumps(res, ensure_ascii=False, indent=2)
        write_msg(
            {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "content": [{"type": "text", "text": text}],
                    "isError": is_err,
                },
            }
        )
    except Exception as e:
        write_msg(
            {
                "jsonrpc": "2.0",
                "id": msg_id,
                "error": {"code": -32000, "message": str(e)},
            }
        )


for raw_line in sys.stdin:
    line = raw_line.strip()
    if not line:
        continue
    try:
        msg = json.loads(line)
    except Exception:
        continue
    msg_id = msg.get("id")
    if msg_id is None:
        continue
    method = msg.get("method") or ""
    params = msg.get("params") or {}
    if method == "server/discover" or method == "ping":
        write_msg({"jsonrpc": "2.0", "id": msg_id, "result": {}})
    elif method == "initialize":
        write_msg(
            {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "protocolVersion": params.get("protocolVersion") or "2025-11-25",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "dsh-subagents", "version": "${PLUGIN_VERSION}"},
                },
            }
        )
    elif method == "tools/list":
        result = call_bridge("tools/list", {})
        if isinstance(result.get("tools"), list):
            tools = result.get("tools")
        else:
            names = result.get("names") or []
            tools = [tool for tool in TOOLS if tool["name"] in names]
        write_msg({"jsonrpc": "2.0", "id": msg_id, "result": {"tools": tools}})
    elif method == "resources/list":
        write_msg({"jsonrpc": "2.0", "id": msg_id, "result": {"resources": []}})
    elif method == "prompts/list":
        write_msg({"jsonrpc": "2.0", "id": msg_id, "result": {"prompts": []}})
    elif method == "tools/call":
        tool_name = params.get("name") or ""
        tool_args = params.get("arguments", {})
        t = threading.Thread(
            target=handle_tool_call,
            args=(msg_id, tool_name, tool_args),
            daemon=True,
        )
        t.start()
    else:
        write_msg({"jsonrpc": "2.0", "id": msg_id, "result": {}})
`;

/**
 * Build static ACP `mcpServers` config (no random port/token/session ID) so
 * `agy acp` does not hash dynamic MCP specs into tool suffixes or bust prompt caches.
 */
export function buildAcpMcpServersSpec({ host, parentEngine, hostId, authDir = '', ensureLocalRuntimeFile }) {
  if (host?.type === 'local') {
    const runtimeFile = ensureLocalRuntimeFile();
    const nodeBin = resolveLocalNodeBinary();
    const env = [
      { name: 'DSH_BRIDGE_RUNTIME_FILE', value: runtimeFile },
      { name: 'DSH_PARENT_ENGINE', value: String(parentEngine) },
      { name: 'DSH_HOST_ID', value: hostId },
    ];
    if (isElectronExecutable(nodeBin)) {
      env.push({ name: 'ELECTRON_RUN_AS_NODE', value: '1' });
    }
    return [
      {
        name: 'dsh-subagents',
        command: nodeBin,
        args: [LOCAL_MCP_BRIDGE_SCRIPT],
        env,
      },
    ];
  }

  if (host?.type === 'ssh' && authDir) {
    const cleanAuth = authDir.replace(/\/+$/, '');
    const remoteExpr = posixPathExpr(`${cleanAuth}/${REMOTE_MCP_BRIDGE_FILENAME}`);
    return [
      {
        name: 'dsh-subagents',
        command: 'sh',
        args: ['-c', `exec python3 ${remoteExpr}`],
        env: [
          { name: 'DSH_BRIDGE_RUNTIME_FILE', value: `${cleanAuth}/${REMOTE_RUNTIME_FILENAME}` },
          { name: 'DSH_PARENT_ENGINE', value: String(parentEngine) },
          { name: 'DSH_HOST_ID', value: hostId },
        ],
      },
    ];
  }

  return [];
}

export function buildCodexMcpConfigSpec({
  host,
  dshSessionId,
  parentEngine,
  hostId,
  authDir = '',
  sessionToken,
  ensureLocalRuntimeFile,
}) {
  if (host?.type === 'local') {
    const runtimeFile = ensureLocalRuntimeFile();
    const nodeBin = resolveLocalNodeBinary();
    return {
      mcp_servers: {
        'dsh-subagents': {
          command: nodeBin,
          args: [LOCAL_MCP_BRIDGE_SCRIPT],
          env: {
            DSH_BRIDGE_RUNTIME_FILE: runtimeFile,
            DSH_BRIDGE_TOKEN: sessionToken,
            DSH_PARENT_SESSION_ID: String(dshSessionId),
            DSH_PARENT_ENGINE: String(parentEngine),
            DSH_HOST_ID: hostId,
            ...(isElectronExecutable(nodeBin) ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
          },
        },
      },
    };
  }

  if (host?.type === 'ssh' && authDir) {
    const cleanAuth = authDir.replace(/\/+$/, '');
    const remoteExpr = posixPathExpr(`${cleanAuth}/${REMOTE_MCP_BRIDGE_FILENAME}`);
    return {
      mcp_servers: {
        'dsh-subagents': {
          command: 'sh',
          args: ['-c', `exec python3 ${remoteExpr}`],
          env: {
            DSH_BRIDGE_RUNTIME_FILE: `${cleanAuth}/${REMOTE_RUNTIME_FILENAME}`,
            DSH_BRIDGE_TOKEN: sessionToken,
            DSH_PARENT_SESSION_ID: String(dshSessionId),
            DSH_PARENT_ENGINE: String(parentEngine),
            DSH_HOST_ID: hostId,
          },
        },
      },
    };
  }

  return null;
}
