import { PLUGIN_VERSION } from '../version.js';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { killProcessTree } from '../host-runner.js';

export const DEFAULT_ANTIGRAVITY_MODELS = [
  { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
  { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
  { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
  { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
  { modelId: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
  { modelId: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
  { modelId: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
  { modelId: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)' },
  { modelId: 'gemini-4-hydrogen-medium', name: 'Gemini 4 Hydrogen (Medium)' },
  { modelId: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
  { modelId: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (XHigh)' },
  { modelId: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
  { modelId: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
  { modelId: 'gemini-pro-orchestrator-argon', name: 'Orchestrator (Argon)' },
  { modelId: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
  { modelId: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
  { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
  { modelId: 'claude-sonnet-5-5-low', name: 'Claude Sonnet 5.5 (Low)' },
  { modelId: 'claude-sonnet-5-5-medium', name: 'Claude Sonnet 5.5 (Medium)' },
  { modelId: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5 (High)' },
];

export class AcpProcessClient {
  constructor({ command, args, env, cwd, label, clientInfo = { name: 'dsh-agent-bridge', version: PLUGIN_VERSION }, logger = console }) {
    this.command = command;
    this.args = args;
    this.env = env;
    this.cwd = typeof cwd === 'string' && cwd.trim() ? cwd.trim() : undefined;
    this.label = label;
    this.clientInfo = clientInfo;
    this.logger = logger;

    this.proc = null;
    this.rl = null;
    this.nextId = 1;
    this.pending = new Map();
    this.stderrTail = [];
    this._stderrTotal = 0;
    this.initialized = false;
    this.initResult = null;
    this.closed = false;
    this.startPromise = null;
    this._procGen = 0;

    this.updateListeners = new Map(); // acpSessionId -> fn(update)
    this.permissionHandler = null; // async (params) => outcome
    this.userInputHandler = null; // optional async (method, params) => result
    this.availableModeIds = null; // Set<string> discovered from session/new or session/load
  }

  isAlive() {
    return Boolean(this.proc && !this.closed && this.proc.exitCode === null && !this.proc.killed);
  }

  getStderrCursor() {
    return this._stderrTotal;
  }

  getStderrSince(cursor = 0, maxChars = 1500) {
    const added = this._stderrTotal - Number(cursor || 0);
    if (added <= 0 || this.stderrTail.length === 0) return '';
    return this.stderrTail.slice(-Math.min(added, this.stderrTail.length)).join('').slice(-maxChars).trim();
  }

  async ensureStarted() {
    if (this.isAlive() && this.initialized) return this.initResult;
    if (this.startPromise) return this.startPromise;
    this.startPromise = this._startInternal().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  async _startInternal() {
    await this.dispose();
    const gen = ++this._procGen;
    this.closed = false;
    this.stderrTail = [];
    this._stderrTotal = 0;

    const proc = spawn(this.command, this.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...(this.env || {}) },
      ...(this.cwd ? { cwd: this.cwd } : {}),
      windowsHide: true,
    });
    this.proc = proc;

    proc.stderr?.on('data', (chunk) => {
      if (gen !== this._procGen) return;
      const text = chunk.toString('utf8');
      this.stderrTail.push(text);
      this._stderrTotal += 1;
      if (this.stderrTail.length > 40) this.stderrTail.shift();
    });

    const rejectAllPending = (err) => {
      for (const [, entry] of this.pending) {
        if (entry.timer) clearTimeout(entry.timer);
        entry.reject(err);
      }
      this.pending.clear();
    };

    proc.once('exit', (code, sig) => {
      if (gen !== this._procGen) return;
      this.closed = true;
      this.initialized = false;
      const tail = this.stderrTail.join('').slice(-500).trim();
      const err = new Error(
        `[${this.label}] ACP 进程退出 (code=${code}, signal=${sig})${tail ? `：${tail}` : ''}`
      );
      rejectAllPending(err);
    });

    proc.once('error', (err) => {
      if (gen !== this._procGen) return;
      this.closed = true;
      this.initialized = false;
      rejectAllPending(err);
    });

    const rl = readline.createInterface({ input: proc.stdout });
    this.rl = rl;
    rl.on('line', (line) => {
      if (gen !== this._procGen) return;
      this._handleLine(line);
    });

    try {
      this.initResult = await this.request(
        'initialize',
        {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
          clientInfo: this.clientInfo,
        },
        30000
      );
      this.initialized = true;
      return this.initResult;
    } catch (err) {
      await this.dispose();
      throw err;
    }
  }

  _handleLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      this.stderrTail.push(`[NON-JSON STDOUT] ${trimmed}\n`);
      this._stderrTotal += 1;
      if (this.stderrTail.length > 40) this.stderrTail.shift();
      return;
    }

    // Response to our RPC request
    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
      const entry = this.pending.get(msg.id);
      if (entry) {
        this.pending.delete(msg.id);
        if (entry.timer) clearTimeout(entry.timer);
        if (msg.error) {
          const e = new Error(msg.error.message || JSON.stringify(msg.error));
          e.rpcError = msg.error;
          entry.reject(e);
        } else {
          entry.resolve(msg.result);
        }
      }
      return;
    }

    // Server -> Client RPC request (e.g. session/request_permission)
    if (msg.id !== undefined && msg.method) {
      this._handleServerRequest(msg);
      return;
    }

    // Server -> Client notification
    if (msg.method === 'session/update') {
      const sid = msg.params?.sessionId;
      const update = msg.params?.update;
      if (sid && update) {
        const listener = this.updateListeners.get(sid);
        if (listener) {
          try {
            listener(update);
          } catch (err) {
            this.logger?.error?.(`[${this.label}] update listener error:`, err);
          }
        }
      }
    }
  }

  async _handleServerRequest(msg) {
    const reply = (result, error) => {
      if (!this.isAlive()) return;
      const payload = error
        ? { jsonrpc: '2.0', id: msg.id, error }
        : { jsonrpc: '2.0', id: msg.id, result };
      try {
        this.proc.stdin.write(JSON.stringify(payload) + '\n');
      } catch {}
    };

    if (msg.method === 'session/request_permission') {
      if (this.permissionHandler) {
        try {
          const outcome = await this.permissionHandler(msg.params);
          reply({ outcome });
        } catch (err) {
          this.logger?.error?.(`[${this.label}] permission handler failed:`, err);
          reply({ outcome: { outcome: 'cancelled' } });
        }
      } else {
        const opts = msg.params?.options || [];
        const deny = opts.find((o) => /reject|deny/i.test(o.kind || o.optionId || ''));
        reply({
          outcome: deny
            ? { outcome: 'selected', optionId: deny.optionId }
            : { outcome: 'cancelled' },
        });
      }
      return;
    }

    if (
      (msg.method === 'session/request_user_input' || msg.method === 'session/ask_question') &&
      this.userInputHandler
    ) {
      try {
        const res = await this.userInputHandler(msg.method, msg.params);
        reply(res ?? { answers: [] });
      } catch (err) {
        this.logger?.error?.(`[${this.label}] userInput handler failed:`, err);
        reply({ answers: [] });
      }
      return;
    }

    this.logger?.warn?.(`[${this.label}] unhandled ACP server request: ${msg.method}`);
    reply(null, { code: -32601, message: `Method not implemented: ${msg.method}` });
  }

  request(method, params, timeoutMs = 600000) {
    return new Promise((resolve, reject) => {
      if (!this.proc || this.closed) {
        reject(new Error(`[${this.label}] ACP process not running`));
        return;
      }
      const id = this.nextId++;
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            this.pending.delete(id);
            reject(new Error(`[${this.label}] RPC timeout (${timeoutMs}ms) on ${method}`));
          }, timeoutMs)
        : null;
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      } catch (err) {
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  notify(method, params) {
    if (!this.isAlive()) return;
    try {
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    } catch {}
  }

  setUpdateListener(acpSessionId, fn) {
    if (fn) this.updateListeners.set(acpSessionId, fn);
    else this.updateListeners.delete(acpSessionId);
  }

  _recordAvailableModes(sessionResult) {
    const raw = sessionResult?.modes?.availableModes;
    if (Array.isArray(raw) && raw.length > 0) {
      const ids = raw.map((m) => String(m?.id || '').trim()).filter(Boolean);
      if (ids.length > 0) this.availableModeIds = new Set(ids);
    }
  }

  async newSession(cwd, mcpServers = []) {
    await this.ensureStarted();
    const res = await this.request('session/new', { cwd, mcpServers: Array.isArray(mcpServers) ? mcpServers : [] }, 35000);
    this._recordAvailableModes(res);
    return res;
  }

  async loadSession(acpSessionId, cwd, mcpServers = []) {
    await this.ensureStarted();
    const res = await this.request('session/load', { sessionId: acpSessionId, cwd, mcpServers: Array.isArray(mcpServers) ? mcpServers : [] }, 35000);
    this._recordAvailableModes(res);
    return res;
  }

  async closeSession(acpSessionId) {
    if (!acpSessionId || !this.isAlive()) return;
    try {
      await this.request('session/close', { sessionId: acpSessionId }, 10000);
    } catch {
      // Best-effort cleanup for ephemeral side sessions
    }
  }

  async setConfigOption(acpSessionId, configId, value) {
    if (!configId || !value) return;
    await this.request('session/set_config_option', { sessionId: acpSessionId, configId, value }, 15000);
  }

  async _trySetSingleMode(acpSessionId, modeId) {
    try {
      await this.request('session/set_mode', { sessionId: acpSessionId, modeId }, 15000);
      return true;
    } catch {
      // Fallback to config option `mode`
    }
    try {
      await this.setConfigOption(acpSessionId, 'mode', modeId);
      return true;
    } catch {
      return false;
    }
  }

  async setMode(acpSessionId, modeId, { fallbackModeId = null } = {}) {
    if (!acpSessionId || !modeId) {
      return { ok: false, requestedMode: modeId || '', appliedMode: '', degraded: false };
    }
    const knownModes = this.availableModeIds;
    const unsupportedKnown = Boolean(knownModes && knownModes.size > 0 && !knownModes.has(modeId));

    if (!unsupportedKnown) {
      if (await this._trySetSingleMode(acpSessionId, modeId)) {
        return { ok: true, requestedMode: modeId, appliedMode: modeId, degraded: false };
      }
    }

    if (fallbackModeId && fallbackModeId !== modeId) {
      const fallbackUnsupported = Boolean(knownModes && knownModes.size > 0 && !knownModes.has(fallbackModeId));
      if (!fallbackUnsupported && (await this._trySetSingleMode(acpSessionId, fallbackModeId))) {
        return { ok: true, requestedMode: modeId, appliedMode: fallbackModeId, degraded: true };
      }
    }

    this.logger?.warn?.(`[${this.label}] failed to set ACP mode=${modeId}${fallbackModeId ? ` (fallback=${fallbackModeId})` : ''}`);
    return { ok: false, requestedMode: modeId, appliedMode: '', degraded: true };
  }

  async setModel(acpSessionId, modelId, baseModel, thoughtLevel) {
    if (baseModel && thoughtLevel) {
      try {
        await this.setConfigOption(acpSessionId, 'model', baseModel);
        await this.setConfigOption(acpSessionId, 'thought_level', thoughtLevel);
        return;
      } catch {
        // Fall through to composite session/set_model
      }
    }
    if (!modelId) return;
    try {
      await this.request('session/set_model', { sessionId: acpSessionId, modelId }, 15000);
    } catch {
      // Ignore if unsupported or already active
    }
  }

  async prompt(acpSessionId, promptBlocks, signal, { cancelGraceMs = 12000 } = {}) {
    let graceTimer = null;
    let rejectOnGrace = null;
    const gracePromise = new Promise((_, reject) => {
      rejectOnGrace = reject;
    });

    const onAbort = () => {
      this.notify('session/cancel', { sessionId: acpSessionId });
      if (!graceTimer && cancelGraceMs > 0) {
        graceTimer = setTimeout(() => {
          rejectOnGrace?.(new Error(`[${this.label}] ACP turn cancelled (grace timeout)`));
        }, cancelGraceMs);
        graceTimer.unref?.();
      }
    };
    if (signal?.aborted) {
      this.notify('session/cancel', { sessionId: acpSessionId });
      throw new Error('Aborted');
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const reqPromise = this.request(
        'session/prompt',
        {
          sessionId: acpSessionId,
          prompt: promptBlocks,
        },
        0
      );
      // Prevent unhandled rejection if gracePromise rejects first while reqPromise later rejects
      reqPromise.catch(() => {});
      return await Promise.race([reqPromise, gracePromise]);
    } finally {
      if (graceTimer) clearTimeout(graceTimer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async dispose() {
    this._procGen++;
    const proc = this.proc;
    this.proc = null;
    this.initialized = false;
    this.closed = true;
    this.updateListeners.clear();
    this.availableModeIds = null;
    try { this.rl?.close(); } catch {}
    this.rl = null;
    for (const [, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(new Error(`[${this.label}] ACP client disposed`));
    }
    this.pending.clear();
    if (!proc) return;
    killProcessTree(proc);
    await new Promise((resolve) => {
      if (proc.exitCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, 2000);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}
