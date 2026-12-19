import { PLUGIN_VERSION } from '../version.js';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { killProcessTree } from '../host-runner.js';

export const DEFAULT_CODEX_MODELS = [
  {
    id: 'gpt-6.2-sol',
    displayName: 'GPT-6.2-Sol',
    defaultReasoningEffort: 'low',
    isDefault: true,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  },
  {
    id: 'gpt-6.2-astra',
    displayName: 'GPT-6.2-Astra',
    defaultReasoningEffort: 'low',
    isDefault: false,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  },
  {
    id: 'gpt-6.1-terra',
    displayName: 'GPT-6.1 Terra',
    defaultReasoningEffort: 'low',
    isDefault: false,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  },
  {
    id: 'gpt-6.1-sol',
    displayName: 'GPT-6.1-Sol',
    defaultReasoningEffort: 'low',
    isDefault: false,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  },
  {
    id: 'gpt-6-astra',
    displayName: 'GPT-6-Astra',
    defaultReasoningEffort: 'low',
    isDefault: false,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  },
  {
    id: 'gpt-6-sol',
    displayName: 'GPT-6-Sol',
    defaultReasoningEffort: 'medium',
    isDefault: false,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  },
  {
    id: 'gpt-6-luna',
    displayName: 'GPT-6-Luna',
    defaultReasoningEffort: 'medium',
    isDefault: false,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    id: 'gpt-5.6-sol',
    displayName: 'GPT-5.6-Sol',
    defaultReasoningEffort: 'low',
    isDefault: false,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  },
  {
    id: 'gpt-5.6-terra',
    displayName: 'GPT-5.6-Terra',
    defaultReasoningEffort: 'medium',
    isDefault: false,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  },
  {
    id: 'gpt-5.6-luna',
    displayName: 'GPT-5.6-Luna',
    defaultReasoningEffort: 'medium',
    isDefault: false,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
];

/**
 * JSON-RPC 2.0 stdio client for `codex app-server` (supports local and SSH-piped processes).
 */
export class CodexAppServerClient {
  constructor({
    command,
    args,
    env,
    label,
    clientInfo = { name: 'dsh-agent-bridge', version: PLUGIN_VERSION },
    logger = console,
  }) {
    this.command = command;
    this.args = args;
    this.env = env;
    this.label = label;
    this.clientInfo = clientInfo;
    this.logger = logger;

    this.proc = null;
    this.rl = null;
    this.nextId = 1;
    this.pending = new Map();
    this.stderrTail = [];
    this.initialized = false;
    this.initResult = null;
    this.closed = false;
    this.startPromise = null;
    this._procGen = 0;

    this.threadListeners = new Map(); // threadId -> fn(method, params)
    this.notificationListener = null; // fn(method, params)
    this.requestHandler = null; // async (method, params) => result
  }

  isAlive() {
    return Boolean(this.proc && !this.closed && this.proc.exitCode === null && !this.proc.killed);
  }

  async ensureStarted() {
    if (this.isAlive() && this.initialized) return this.initResult;
    if (this.startPromise) return this.startPromise;
    this.startPromise = this._startInternal().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  _notifyThreadListenersOfFatalError(err) {
    const message = err?.message || String(err || 'Codex app-server disconnected');
    for (const listener of [...this.threadListeners.values()]) {
      try {
        listener('error', { willRetry: false, error: { message } });
      } catch (cbErr) {
        this.logger?.warn?.('[dsh-agent-bridge] Codex fatal thread listener error:', cbErr);
      }
    }
  }

  async _startInternal() {
    await this.dispose();
    const gen = ++this._procGen;
    this.closed = false;
    this.stderrTail = [];

    const spawnEnv = this.env ? { ...this.env } : { ...process.env };
    for (const [k, v] of Object.entries(spawnEnv)) {
      if (v === undefined) delete spawnEnv[k];
    }
    const proc = spawn(this.command, this.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: spawnEnv,
      windowsHide: true,
    });
    this.proc = proc;

    proc.stderr?.on('data', (chunk) => {
      if (gen !== this._procGen) return;
      const text = chunk.toString('utf8');
      this.stderrTail.push(text);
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
        `[${this.label}] Codex app-server 进程退出 (code=${code}, signal=${sig})${tail ? `：${tail}` : ''}`
      );
      rejectAllPending(err);
      this._notifyThreadListenersOfFatalError(err);
    });

    proc.once('error', (err) => {
      if (gen !== this._procGen) return;
      this.closed = true;
      this.initialized = false;
      rejectAllPending(err);
      this._notifyThreadListenersOfFatalError(err);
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
          clientInfo: this.clientInfo,
          capabilities: { experimentalApi: true },
        },
        30000
      );
      this.notify('initialized', {});
      this.initialized = true;
      return this.initResult;
    } catch (err) {
      await this.dispose();
      throw err;
    }
  }

  _send(msg) {
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) {
      throw new Error(`[${this.label}] Codex app-server stdin is not writable`);
    }
    this.proc.stdin.write(`${JSON.stringify(msg)}\n`);
  }

  notify(method, params = {}) {
    if (!this.isAlive()) return;
    try {
      this._send({ jsonrpc: '2.0', method, params });
    } catch {}
  }

  request(method, params = {}, timeoutMs = 120000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, timer: null };
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`[${this.label}] Codex RPC ${method} 超时 (${timeoutMs}ms)`));
        }, timeoutMs);
      }
      this.pending.set(id, entry);
      try {
        this._send({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        if (entry.timer) clearTimeout(entry.timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  _handleLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }

    // 1. Response to one of our outgoing requests
    if (msg.id !== undefined && !msg.method) {
      const entry = this.pending.get(msg.id);
      if (entry) {
        this.pending.delete(msg.id);
        if (entry.timer) clearTimeout(entry.timer);
        if (msg.error) {
          const detail = msg.error.message || JSON.stringify(msg.error);
          entry.reject(new Error(`Codex error (${msg.error.code ?? 'unknown'}): ${detail}`));
        } else {
          entry.resolve(msg.result);
        }
      }
      return;
    }

    // 2. Server-initiated JSON-RPC request (approvals, user input)
    if (msg.id !== undefined && msg.method) {
      this._handleServerRequest(msg).catch((err) => {
        this.logger?.warn?.(`[dsh-agent-bridge] Codex server request ${msg.method} error:`, err);
      });
      return;
    }

    // 3. Server notification
    if (msg.method) {
      const params = msg.params || {};
      const tid = params.threadId || params.thread?.id || null;
      if (tid) {
        const listener = this.threadListeners.get(tid);
        if (listener) {
          try {
            listener(msg.method, params);
          } catch (err) {
            this.logger?.warn?.(`[dsh-agent-bridge] Codex thread listener error:`, err);
          }
        }
      }
      if (typeof this.notificationListener === 'function') {
        try {
          this.notificationListener(msg.method, params);
        } catch (err) {
          this.logger?.warn?.(`[dsh-agent-bridge] Codex notification listener error:`, err);
        }
      }
    }
  }

  async _handleServerRequest(msg) {
    const safeReply = (payload) => {
      if (!this.isAlive()) return;
      try {
        this._send(payload);
      } catch {}
    };
    if (typeof this.requestHandler === 'function') {
      try {
        const result = await this.requestHandler(msg.method, msg.params || {});
        safeReply({ jsonrpc: '2.0', id: msg.id, result });
        return;
      } catch (err) {
        safeReply({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32000, message: err?.message || String(err) },
        });
        return;
      }
    }
    safeReply({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: `Method not handled: ${msg.method}` },
    });
  }

  setThreadListener(threadId, fn) {
    if (!threadId) return;
    if (!fn) this.threadListeners.delete(threadId);
    else this.threadListeners.set(threadId, fn);
  }

  async readAccount() {
    await this.ensureStarted();
    return this.request('account/read', {}, 20000);
  }

  async readRateLimits() {
    await this.ensureStarted();
    return this.request('account/rateLimits/read', {}, 20000);
  }

  async startLogin(params) {
    await this.ensureStarted();
    return this.request('account/login/start', params, 30000);
  }

  async cancelLogin(loginId) {
    if (!this.isAlive() || !loginId) return;
    try {
      await this.request('account/login/cancel', { loginId }, 10000);
    } catch {}
  }

  async logout() {
    await this.ensureStarted();
    return this.request('account/logout', {}, 20000);
  }

  async listModels() {
    await this.ensureStarted();
    return this.request('model/list', {}, 25000);
  }

  async startThread({ cwd, model, sandbox, approvalPolicy, ephemeral = false, config = null } = {}) {
    await this.ensureStarted();
    return this.request(
      'thread/start',
      {
        ...(cwd ? { cwd } : {}),
        ...(model ? { model } : {}),
        ...(sandbox ? { sandbox } : {}),
        ...(approvalPolicy ? { approvalPolicy } : {}),
        ...(ephemeral ? { ephemeral: true } : {}),
        ...(config && typeof config === 'object' ? { config } : {}),
      },
      45000
    );
  }

  async resumeThread({ threadId, cwd, model, sandbox, approvalPolicy, config = null } = {}) {
    await this.ensureStarted();
    return this.request(
      'thread/resume',
      {
        threadId,
        excludeTurns: true,
        ...(cwd ? { cwd } : {}),
        ...(model ? { model } : {}),
        ...(sandbox ? { sandbox } : {}),
        ...(approvalPolicy ? { approvalPolicy } : {}),
        ...(config && typeof config === 'object' ? { config } : {}),
      },
      45000
    );
  }

  async forkThread({ threadId, cwd, model, sandbox, approvalPolicy, ephemeral = true, config = null } = {}) {
    await this.ensureStarted();
    return this.request(
      'thread/fork',
      {
        threadId,
        ephemeral: Boolean(ephemeral),
        excludeTurns: true,
        ...(cwd ? { cwd } : {}),
        ...(model ? { model } : {}),
        ...(sandbox ? { sandbox } : {}),
        ...(approvalPolicy ? { approvalPolicy } : {}),
        ...(config && typeof config === 'object' ? { config } : {}),
      },
      45000
    );
  }

  async compactThread(threadId) {
    await this.ensureStarted();
    return this.request('thread/compact/start', { threadId }, 120000);
  }

  async startTurn({ threadId, input, cwd, model, effort, sandboxPolicy, approvalPolicy } = {}) {
    await this.ensureStarted();
    return this.request(
      'turn/start',
      {
        threadId,
        input,
        ...(cwd ? { cwd } : {}),
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(sandboxPolicy ? { sandboxPolicy } : {}),
        ...(approvalPolicy ? { approvalPolicy } : {}),
      },
      60000
    );
  }

  async interruptTurn(threadId, turnId) {
    if (!this.isAlive() || !threadId || !turnId) return;
    try {
      await this.request('turn/interrupt', { threadId, turnId }, 10000);
    } catch {}
  }

  async deleteThread(threadId) {
    if (!this.isAlive() || !threadId) return;
    try {
      await this.request('thread/delete', { threadId }, 10000);
    } catch {
      try {
        await this.request('thread/archive', { threadId }, 10000);
      } catch {}
    }
  }

  async dispose() {
    this._procGen++;
    this.closed = true;
    this.initialized = false;
    const disposeErr = new Error(`[${this.label}] Codex app-server disposed`);
    this._notifyThreadListenersOfFatalError(disposeErr);
    this.threadListeners.clear();
    this.notificationListener = null;
    for (const [, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(disposeErr);
    }
    this.pending.clear();
    if (this.rl) {
      try { this.rl.close(); } catch {}
      this.rl = null;
    }
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      killProcessTree(p);
      await new Promise((resolve) => {
        if (p.exitCode !== null) {
          resolve();
          return;
        }
        const timer = setTimeout(resolve, 2000);
        p.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
}
