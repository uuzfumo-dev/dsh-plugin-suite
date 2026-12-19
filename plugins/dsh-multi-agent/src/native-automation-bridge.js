import crypto from 'node:crypto';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import {
  buildSshBaseArgs,
  killProcessTree,
  posixPathExpr,
  shellQuote,
} from './host-runner.js';
import { isFailClosedNoPrompt, resolveAcpModeForAgent } from './permission-bridge.js';
import { sanitizeEnvMap } from './store.js';
import { askBridgeApproval, buildApprovalQuestionItem } from './user-questions-bridge.js';

const DEFAULT_JOB_MAX_RUNTIME_SECONDS = 3600;
const MIN_JOB_MAX_RUNTIME_SECONDS = 10;
const MAX_JOB_MAX_RUNTIME_SECONDS = 86400;
const DEFAULT_WAIT_SECONDS = 30;
const MAX_WAIT_SECONDS = 115;
const INLINE_WAKEUP_OUTPUT_BYTES = 2048;
const FALLBACK_MAX_CONCURRENT_PER_OWNER = 10;
const FALLBACK_RING_CAP_BYTES = 256 * 1024;

function defaultTimeZone() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof tz === 'string' && tz.trim()) return tz.trim();
  } catch {}
  return 'UTC';
}

function normalizeClockTime(raw) {
  const s = String(raw || '').trim();
  if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s)) {
    return `${s}:00`;
  }
  return s;
}

/**
 * Convert simplified MCP schedule arguments into DSH native `ctx.schedule` timing payload.
 * Mirrors `@deepseek-ai/dsh-schedule` `validateTiming` exact key contracts.
 */
export function buildScheduleTimingPayload(args = {}) {
  const kind = String(args.kind || '').trim().toLowerCase();
  if (!kind) {
    throw new Error('缺少 timing kind（可选：after / at / every / daily / weekly / cron / rrule）');
  }

  if (kind === 'after') {
    const sec = Number(args.after_seconds);
    if (!Number.isSafeInteger(sec) || sec <= 0) {
      throw new Error('after_seconds 必须是正整数秒数');
    }
    return { kind: 'after', after_seconds: sec };
  }

  if (kind === 'at') {
    if (typeof args.at === 'string' && args.at.trim()) {
      return { kind: 'at', at: args.at.trim() };
    }
    if (args.at && typeof args.at === 'object' && !Array.isArray(args.at)) {
      const date = String(args.at.date || '').trim();
      const time = normalizeClockTime(args.at.time);
      const tz = String(args.at.time_zone || args.time_zone || defaultTimeZone()).trim();
      if (!date || !time) {
        throw new Error('at 本地时间对象必须提供 date (YYYY-MM-DD) 与 time (HH:mm:ss)');
      }
      return { kind: 'at', at: { date, time, time_zone: tz } };
    }
    throw new Error('kind=at 必须提供 RFC3339 时间字符串（如 2026-12-01T09:00:00+08:00）或 { date, time, time_zone } 对象');
  }

  if (kind === 'every') {
    const sec = Number(args.every_seconds);
    if (!Number.isSafeInteger(sec) || sec < 60) {
      throw new Error('every_seconds 必须是 >= 60 的整数（DSH 原生最小循环间隔为 60 秒）');
    }
    return { kind: 'every', every_seconds: sec };
  }

  if (kind === 'daily') {
    const time = normalizeClockTime(args.time);
    const tz = String(args.time_zone || defaultTimeZone()).trim();
    if (!time) throw new Error('kind=daily 必须提供 time（HH:mm 或 HH:mm:ss）');
    return { kind: 'daily', daily: { time, time_zone: tz } };
  }

  if (kind === 'weekly') {
    const time = normalizeClockTime(args.time);
    const tz = String(args.time_zone || defaultTimeZone()).trim();
    const weekdays = Array.isArray(args.weekdays) ? args.weekdays : [];
    if (!time) throw new Error('kind=weekly 必须提供 time（HH:mm 或 HH:mm:ss）');
    if (weekdays.length === 0) throw new Error('kind=weekly 必须提供 weekdays（如 [1,3,5] 或 ["MO","WE","FR"]）');
    return { kind: 'weekly', weekly: { time, time_zone: tz, weekdays } };
  }

  if (kind === 'cron') {
    const expr = String(args.cron_expression || args.cron || '').trim();
    const tz = String(args.time_zone || defaultTimeZone()).trim();
    if (!expr) throw new Error('kind=cron 必须提供 5 字段 cron_expression（如 "*/5 * * * *"）');
    return { kind: 'cron', cron: { expression: expr, time_zone: tz } };
  }

  if (kind === 'rrule') {
    const rrule = String(args.rrule || '').trim();
    if (!rrule) throw new Error('kind=rrule 必须提供 RFC 5545 rrule 字符串');
    return { kind: 'rrule', rrule };
  }

  throw new Error(`不支持的定时类型 kind="${kind}"，可选：after / at / every / daily / weekly / cron / rrule`);
}

function renderChunksDelta(chunks = [], lossy = false, spillPaths = []) {
  const visible = (chunks || []).filter((c) => c && c.channel !== 'log');
  const out = visible.filter((c) => c.channel !== 'stderr').map((c) => c.text || '').join('');
  const err = visible.filter((c) => c.channel === 'stderr').map((c) => c.text || '').join('');
  const sep = out.length > 0 && !out.endsWith('\n') ? '\n' : '';
  let body = out + (err.length > 0 ? `${sep}[stderr]\n${err}` : '');
  if (lossy || visible.some((c) => c.gapBefore === true)) {
    const notice = `[部分早期输出已从环形缓冲淘汰${spillPaths?.length ? `；完整日志：${spillPaths.join(', ')}` : ''}]`;
    body = `${body}${body.length > 0 && !body.endsWith('\n') ? '\n' : ''}${notice}`;
  }
  return body;
}

function utf8Tail(text, maxBytes) {
  const raw = Buffer.from(String(text || ''), 'utf8');
  if (raw.length <= maxBytes) return String(text || '');
  let start = raw.length - maxBytes;
  while (start < raw.length && (raw[start] & 0xc0) === 0x80) start += 1;
  return raw.subarray(start).toString('utf8');
}

function formatPublicJob(job) {
  if (!job || typeof job !== 'object') return null;
  const detail = job.progress ?? job.detail;
  return {
    id: job.id,
    kind: job.kind,
    label: job.label,
    status: job.status,
    ...(detail !== undefined ? { detail } : {}),
    startedAt: job.startedAt,
    ...(job.finishedAt !== undefined ? { finishedAt: job.finishedAt } : {}),
  };
}

function buildWakeupNoticeMessage({ job, outputText = '', wakeupPrompt = '', hostLabel = '' }) {
  const pub = formatPublicJob(job) || { id: String(job?.id || ''), kind: 'monitor', label: '', status: 'completed' };
  const shortLabel = String(pub.label || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const statusStr = pub.detail ? `[status: ${pub.status}, ${pub.detail}]` : `[status: ${pub.status}]`;
  const summary = `${pub.kind} ${shortLabel || pub.id} ${statusStr}`.slice(0, 140);

  const lines = [
    `[后台监控任务已结束] job_id=${pub.id}${hostLabel ? ` (${hostLabel})` : ''}`,
    `任务：${shortLabel || pub.id}`,
    `状态：${statusStr}`,
  ];
  if (wakeupPrompt && String(wakeupPrompt).trim()) {
    lines.push(`触发后指令：${String(wakeupPrompt).trim()}`);
  }
  const cleanOut = String(outputText || '').replace(/\n+$/, '');
  if (!cleanOut) {
    lines.push('输出：(无新输出)');
  } else if (Buffer.byteLength(cleanOut, 'utf8') <= INLINE_WAKEUP_OUTPUT_BYTES) {
    lines.push(`输出：\n${cleanOut}`);
  } else {
    const tail = utf8Tail(cleanOut, INLINE_WAKEUP_OUTPUT_BYTES);
    lines.push(`输出尾部（已截断，完整内容可调用 dsh_job(action="output") 查看）：\n${tail}`);
  }

  return Object.freeze({
    id: crypto.randomUUID(),
    role: 'user',
    content: Object.freeze([{ type: 'text', text: lines.join('\n') }]),
    source: Object.freeze({
      kind: 'tool-jobs',
      form: 'notice',
      summary,
    }),
  });
}

function buildLocalShellSpec(command, { cwd, env, shell = 'auto', platform = process.platform } = {}) {
  const cleanCmd = String(command || '');
  const mergedEnv = { ...process.env, ...sanitizeEnvMap(env) };
  const cleanShell = String(shell || 'auto').trim().toLowerCase();

  if (platform === 'win32') {
    if (cleanShell === 'cmd') {
      return {
        command: process.env.ComSpec || 'cmd.exe',
        args: ['/d', '/s', '/c', `"${cleanCmd}"`],
        cwd,
        env: mergedEnv,
        windowsVerbatimArguments: true,
      };
    }
    if (cleanShell === 'bash') {
      return {
        command: 'bash',
        args: ['-lc', cleanCmd],
        cwd,
        env: mergedEnv,
      };
    }
    const exe = cleanShell === 'powershell' ? 'powershell.exe' : (cleanShell === 'pwsh' ? 'pwsh' : 'powershell.exe');
    return {
      command: exe,
      args: ['-NoProfile', '-NonInteractive', '-Command', cleanCmd],
      cwd,
      env: mergedEnv,
    };
  }

  const posixShell = cleanShell === 'bash' ? 'bash' : '/bin/sh';
  return {
    command: posixShell,
    args: ['-c', cleanCmd],
    cwd,
    env: mergedEnv,
  };
}

function buildRemoteShellSpec(host, command, { cwd = '~' } = {}) {
  const sshArgs = buildSshBaseArgs(host);
  const envExports = Object.entries(sanitizeEnvMap(host?.env))
    .map(([k, v]) => `export ${k}=${shellQuote(v)}`)
    .join('; ');
  const remoteScript = [
    cwd ? `cd ${posixPathExpr(cwd)} || exit 1` : '',
    envExports,
    `exec /bin/sh -c ${shellQuote(String(command || ''))}`,
  ]
    .filter(Boolean)
    .join('; ');
  return {
    command: 'ssh',
    args: [...sshArgs, remoteScript],
    env: { ...process.env },
  };
}

/**
 * Thin bridge exposing DSH's native `ctx.schedule` (durable cron/rrule reminders)
 * and `ctx.jobs` (post-turn background monitor scripts with automatic `agent.followup`
 * wakeup) to external Antigravity & Codex sessions via the existing MCP bridge.
 *
 * Reuses DSH's native services, session-header Jobs UI, Schedule UI, and archive
 * cleanup directly — zero duplicate schedulers or custom UI panels.
 */
export class NativeAutomationBridge {
  constructor({
    ctx,
    store,
    subagentBridge,
    logger = console,
  }) {
    this.ctx = ctx;
    this.store = store;
    this.subagentBridge = subagentBridge;
    this.logger = logger;

    this.approvalAbort = new AbortController();
    this.ownerControllerDisposers = new Map();
    this.globalControllerDisposer = null;
    this.eventsDisposer = null;
    this.subscribedJobsSvc = null;
    this.trackedJobs = new Map(); // jobId -> { ownerId, label, hostLabel, wakeupPrompt, notifyOnComplete, killedByModel }
    this.fallbackJobs = new Map(); // jobId -> fallback record (used only when ctx.jobs is unavailable)
  }

  _getScheduleService() {
    return (typeof this.ctx?.get === 'function' ? this.ctx.get('schedule') : this.ctx?.schedule) ?? null;
  }

  _getJobsService() {
    return (typeof this.ctx?.get === 'function' ? this.ctx.get('jobs') : this.ctx?.jobs) ?? null;
  }

  getCapabilities() {
    return {
      schedule: Boolean(this._getScheduleService()),
      // Background jobs can run via the bridge's local fallback.
      jobs: true,
    };
  }

  _assertWritableSession(parentSessionId, actionLabel = '此操作') {
    if (this.approvalAbort.signal.aborted || this.store?.getAutomationConfig?.().enabled === false) {
      throw new Error('自动化能力已停用。');
    }
    if (this.subagentBridge?.isBtwChild?.(parentSessionId)) {
      throw new Error(`${actionLabel}在只读 /btw 旁路分支中不可用，请先在主对话中执行或将分支转为独立会话。`);
    }
    const agent = this.ctx?.agents?.get?.(parentSessionId);
    if (!agent) throw new Error('当前会话不存在活跃 Agent，已拒绝自动化写操作。');
    const perm = resolveAcpModeForAgent(this.ctx, agent);
    if (perm.mode === 'plan') {
      throw new Error(`当前会话处于 Plan / 只读模式，已拦截 ${actionLabel}。`);
    }
    return { agent, mode: perm.mode, perm };
  }

  async _approveWrite(parentSessionId, actionLabel, detail, { signal: rpcSignal } = {}) {
    const { agent, mode, perm } = this._assertWritableSession(parentSessionId, actionLabel);
    const signals = new Set([this.approvalAbort.signal]);
    if (rpcSignal) signals.add(rpcSignal);
    for (const driver of [this.subagentBridge?.antigravity, this.subagentBridge?.codex]) {
      for (const turn of driver?.activeTurns?.values() || []) {
        if (turn.dshSessionId === parentSessionId && turn.signal) signals.add(turn.signal);
      }
    }
    const cancellationError = () => new Error(`审批已取消，已拒绝${actionLabel}。`);
    const checkCancellation = () => {
      for (const signal of signals) {
        if (signal.aborted) throw cancellationError();
      }
    };
    checkCancellation();
    if (mode === 'auto') return checkCancellation;
    if (agent.session?.header?.origin === 'subagent' || isFailClosedNoPrompt(perm)) {
      throw new Error(`当前子代理/免弹窗会话禁止交互审批，已自动拒绝${actionLabel}，请向父会话汇报权限受限。`);
    }
    const userQuestions = typeof this.ctx?.get === 'function' ? this.ctx.get('userQuestions') : this.ctx?.userQuestions;
    if (typeof userQuestions?.ask !== 'function') throw new Error('审批服务不可用，已拒绝自动化写操作。');

    let signal;
    let forwardAbort;
    if (typeof AbortSignal.any === 'function') {
      signal = AbortSignal.any([...signals]);
    } else {
      const controller = new AbortController();
      signal = controller.signal;
      forwardAbort = (event) => controller.abort(event.target.reason);
      for (const source of signals) source.addEventListener('abort', forwardAbort, { once: true });
    }
    try {
      const approvalItem = buildApprovalQuestionItem({
        id: 'bridge-automation-permission',
        header: 'DSH Automation',
        questionEn: `Allow ${actionLabel}?`,
        questionZh: `允许${actionLabel}？`,
        detailEn: detail,
        detailZh: detail,
        subjectName: actionLabel,
        allowAlways: false,
      });
      const res = await askBridgeApproval({
        userQuestions,
        agent,
        signal,
        sessionId: parentSessionId,
        question: approvalItem,
        logger: this.logger,
      });
      if (res.outcome === 'aborted' || signal.aborted) throw cancellationError();
      if (res.outcome !== 'allow') {
        throw new Error(`Approval declined for ${actionLabel}.`);
      }
      if (this._assertWritableSession(parentSessionId, actionLabel).agent !== agent) {
        throw new Error('Session changed; approval is required again.');
      }
      return checkCancellation;
    } finally {
      if (forwardAbort) {
        for (const source of signals) source.removeEventListener('abort', forwardAbort);
      }
    }
  }

  // =========================================================================
  // 0. Unified MCP Action Dispatchers (`dsh_schedule`, `dsh_job`)
  // =========================================================================

  async handleScheduleTool(parentSessionId, args = {}, options = {}) {
    const subAction = String(args?.action || '').trim().toLowerCase();
    if (!subAction) {
      return { ok: false, error: 'dsh_schedule 缺少 action 参数（可选：create / list / update / pause / resume / delete / run_now）。' };
    }
    if (subAction === 'create') return this.scheduleCreate(parentSessionId, args, options);
    if (subAction === 'list') return this.scheduleList(parentSessionId, args);
    if (['update', 'pause', 'resume', 'delete', 'run_now'].includes(subAction)) {
      return this.scheduleEdit(parentSessionId, args, options);
    }
    return { ok: false, error: `dsh_schedule 不支持的 action="${subAction}"（可选：create / list / update / pause / resume / delete / run_now）。` };
  }

  async handleJobTool(parentSessionId, args = {}, options = {}) {
    const subAction = String(args?.action || '').trim().toLowerCase();
    if (!subAction) {
      return { ok: false, error: 'dsh_job 缺少 action 参数（可选：start / list / output / kill）。' };
    }
    if (subAction === 'start') return this.jobStart(parentSessionId, args, options);
    if (subAction === 'list') return this.jobList(parentSessionId);
    if (subAction === 'output') return this.jobOutput(parentSessionId, args);
    if (subAction === 'kill') return this.jobKill(parentSessionId, args, options);
    return { ok: false, error: `dsh_job 不支持的 action="${subAction}"（可选：start / list / output / kill）。` };
  }

  // =========================================================================
  // 1. DSH Native `ctx.schedule` Delegation
  // =========================================================================

  async scheduleCreate(parentSessionId, args = {}, options = {}) {
    this._assertWritableSession(parentSessionId, '创建定时任务');
    const scheduleSvc = this._getScheduleService();
    if (!scheduleSvc || typeof scheduleSvc.create !== 'function') {
      return { ok: false, error: '当前 DSH 实例未挂载原生定时任务服务（ctx.schedule 不可用）。' };
    }

    const title = String(args.title || '').trim();
    const prompt = String(args.prompt || '').trim();
    if (!title) return { ok: false, error: 'title 不能为空（最多 120 字符）。' };
    if (!prompt) return { ok: false, error: 'prompt 不能为空。' };

    const timing = buildScheduleTimingPayload(args);
    const targetMode = String(args.target || 'this_session').trim().toLowerCase();
    const parentAgent = this.ctx?.agents?.get?.(parentSessionId);
    let target;
    if (targetMode === 'this_session' || targetMode === 'session') {
      target = { kind: 'session', sessionId: parentSessionId };
    } else if (targetMode === 'new_once' || targetMode === 'new') {
      const cwd = String(args.cwd || parentAgent?.session?.header?.cwd || '').trim();
      const parentPreset = this.ctx?.agentPresets?.presetForSession?.(parentAgent?.session);
      const preset = String(
        args.preset ||
        (parentPreset && parentPreset !== 'external-agent' ? parentPreset : '') ||
        ''
      ).trim();
      target = {
        kind: targetMode,
        create: {
          ...(cwd ? { cwd } : {}),
          ...(preset ? { agentPreset: preset } : {}),
        },
      };
    } else {
      return { ok: false, error: `不支持的 target="${targetMode}"，可选：this_session / new_once / new` };
    }

    const checkCancellation = await this._approveWrite(parentSessionId, '创建定时任务', JSON.stringify({ title, prompt, timing, target }, null, 2), options);
    checkCancellation();
    const entry = await scheduleSvc.create({ title, prompt, timing, target }, parentSessionId);
    return {
      ok: true,
      schedule: entry,
      message: `已创建 DSH 原生定时任务「${entry?.title || title}」（ID: ${entry?.id || ''}），下次触发时间：${entry?.scheduledAt || '未知'}。`,
    };
  }

  async scheduleList(parentSessionId, args = {}) {
    const scheduleSvc = this._getScheduleService();
    if (!scheduleSvc || typeof scheduleSvc.list !== 'function') {
      return { ok: false, error: '当前 DSH 实例未挂载原生定时任务服务（ctx.schedule 不可用）。' };
    }
    const req = {};
    if (typeof args.active_only === 'boolean') {
      req.active = args.active_only;
    }
    if (Number.isSafeInteger(Number(args.limit)) && Number(args.limit) >= 1) {
      req.limit = Math.min(500, Number(args.limit));
    }
    const page = await scheduleSvc.list(req);
    const items = Array.isArray(page?.items) ? page.items : [];
    return {
      ok: true,
      total: page?.total ?? items.length,
      shown: page?.shown ?? items.length,
      schedules: items.map((item) => ({
        ...item,
        forThisSession:
          item?.target?.kind !== 'new' &&
          String(item?.target?.sessionId || '') === String(parentSessionId || ''),
      })),
    };
  }

  async scheduleEdit(parentSessionId, args = {}, options = {}) {
    this._assertWritableSession(parentSessionId, '修改/删除定时任务');
    const scheduleSvc = this._getScheduleService();
    if (!scheduleSvc) {
      return { ok: false, error: '当前 DSH 实例未挂载原生定时任务服务（ctx.schedule 不可用）。' };
    }

    const id = String(args.id || '').trim();
    const action = String(args.action || '').trim().toLowerCase();
    if (!id) return { ok: false, error: '缺少定时任务 id' };

    if (action === 'run_now') {
      if (typeof scheduleSvc.run !== 'function') {
        return { ok: false, error: '当前 DSH schedule 服务不支持立即执行（run）。' };
      }
      const checkCancellation = await this._approveWrite(parentSessionId, '立即运行定时任务', id, options);
      checkCancellation();
      const res = await scheduleSvc.run({ id });
      if (res?.code) return { ok: false, code: res.code, error: `立即执行失败：${res.code}` };
      return { ok: true, schedule: res };
    }

    if (typeof scheduleSvc.edit !== 'function') {
      return { ok: false, error: '当前 DSH schedule 服务不支持编辑（edit）。' };
    }

    if (action === 'delete') {
      const checkCancellation = await this._approveWrite(parentSessionId, '删除定时任务', id, options);
      checkCancellation();
      const res = await scheduleSvc.edit({ id, action: 'delete' }, parentSessionId);
      if (res?.code) return { ok: false, code: res.code, error: `删除失败：${res.code}` };
      return { ok: true, deleted: true, id };
    }

    if (action === 'pause' || action === 'resume') {
      const checkCancellation = await this._approveWrite(parentSessionId, action === 'pause' ? '暂停定时任务' : '恢复定时任务', id, options);
      checkCancellation();
      const res = await scheduleSvc.edit(
        { id, action: 'update', patch: { active: action === 'resume' } },
        parentSessionId
      );
      if (res?.code) return { ok: false, code: res.code, error: `操作失败：${res.code}` };
      return { ok: true, schedule: res };
    }

    if (action === 'update') {
      const patch = {};
      if (typeof args.title === 'string' && args.title.trim()) patch.title = args.title.trim();
      if (typeof args.prompt === 'string' && args.prompt.trim()) patch.prompt = args.prompt.trim();
      if (args.kind) patch.timing = buildScheduleTimingPayload(args);
      if (Object.keys(patch).length === 0) {
        return { ok: false, error: 'action=update 至少需要提供 title、prompt 或新的定时规则（kind）之一。' };
      }
      const checkCancellation = await this._approveWrite(parentSessionId, '更新定时任务', JSON.stringify({ id, patch }, null, 2), options);
      checkCancellation();
      const res = await scheduleSvc.edit({ id, action: 'update', patch }, parentSessionId);
      if (res?.code) return { ok: false, code: res.code, error: `更新失败：${res.code}` };
      return { ok: true, schedule: res };
    }

    return { ok: false, error: `不支持的 action="${action}"，可选：update / pause / resume / delete / run_now` };
  }

  // =========================================================================
  // 2. DSH Native `ctx.jobs` Background Monitor Script Delegation
  // =========================================================================

  _ensureJobControllerForOwner(owner, jobsSvc) {
    if (!owner || !jobsSvc) return;
    if (this.ownerControllerDisposers.has(owner)) return;
    // Prefer attaching strictly inside the external-agent owner's Cordis scope
    // so standard DSH presets are completely untouched.
    const ownerScopedJobs = typeof owner?.ctx?.get === 'function' ? owner.ctx.get('jobs') : owner?.ctx?.jobs;
    if (ownerScopedJobs && typeof ownerScopedJobs.attachController === 'function') {
      try {
        const dispose = ownerScopedJobs.attachController('dsh-agent-bridge');
        this.ownerControllerDisposers.set(owner, dispose);
      } catch (err) {
        this.logger?.warn?.(`[dsh-agent-bridge] owner-scoped jobs.attachController failed: ${err?.message || err}`);
      }
    }
  }

  _ensureJobsEventSubscription(jobsSvc) {
    if (!jobsSvc || typeof jobsSvc.events?.subscribe !== 'function') return;
    if (this.subscribedJobsSvc === jobsSvc && this.eventsDisposer) return;
    if (this.eventsDisposer) {
      try { this.eventsDisposer(); } catch {}
      this.eventsDisposer = null;
    }
    this.subscribedJobsSvc = jobsSvc;
    this.eventsDisposer = jobsSvc.events.subscribe({ owners: 'all' }, (event) => {
      this._handleNativeJobEvent(jobsSvc, event);
    });
  }

  _deliverWakeupToOwner(ownerId, job, outputText, meta) {
    const owner = this.ctx?.agents?.get?.(ownerId);
    if (!owner) return false;
    const msg = buildWakeupNoticeMessage({
      job,
      outputText,
      wakeupPrompt: meta?.wakeupPrompt || '',
      hostLabel: meta?.hostLabel || '',
    });
    try {
      if (owner.status === 'idle' && typeof owner.followup === 'function') {
        owner.followup(msg);
        try {
          void this.ctx?.sessions?.flush?.(owner.session)?.catch?.(() => {});
        } catch {}
        return true;
      }
      if (typeof owner.inject === 'function') {
        owner.inject(msg);
        return true;
      }
      if (typeof owner.followup === 'function') {
        owner.followup(msg);
        return true;
      }
    } catch (err) {
      this.logger?.warn?.(`[dsh-agent-bridge] background job wakeup delivery failed for ${job?.id}: ${err?.message || err}`);
    }
    return false;
  }

  _handleNativeJobEvent(jobsSvc, event) {
    if (!event || !event.job?.id) return;
    const jobId = String(event.job.id);
    const meta = this.trackedJobs.get(jobId);
    if (!meta) return;

    if (event.type === 'removed') {
      this.trackedJobs.delete(jobId);
      return;
    }
    if (event.type !== 'settled') return;

    this.trackedJobs.delete(jobId);
    if (event.cause === 'teardown' || event.awaited || meta.killedByModel || !meta.notifyOnComplete) {
      return;
    }

    let outputText = '';
    try {
      const read = jobsSvc.read(jobId, meta.ownerId);
      outputText = renderChunksDelta(read?.chunks, read?.lossy, read?.job?.output?.spillPaths);
    } catch {}

    this._deliverWakeupToOwner(meta.ownerId, event.job, outputText, meta);
  }

  _spawnMonitorProcess(route, command, { shell, maxRuntimeSeconds, appendChunk }) {
    const spec = route.isRemote
      ? buildRemoteShellSpec(route.host, command, { cwd: route.cwd })
      : buildLocalShellSpec(command, {
          cwd: route.cwd && fs.existsSync(route.cwd) ? route.cwd : undefined,
          env: route.host?.env,
          shell,
        });

    let child = null;
    let settled = false;
    let cancelledReason = null;
    let timedOut = false;
    let runtimeTimer = null;

    const cleanupTimer = () => {
      if (runtimeTimer) {
        clearTimeout(runtimeTimer);
        runtimeTimer = null;
      }
    };

    const done = new Promise((resolve) => {
      const finish = (outcome) => {
        if (settled) return;
        settled = true;
        cleanupTimer();
        resolve(outcome);
      };

      try {
        child = spawn(spec.command, spec.args, {
          cwd: spec.cwd,
          env: spec.env,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        });
      } catch (err) {
        finish({ status: 'failed', detail: `spawn failed: ${err?.message || err}` });
        return;
      }

      child.stdout?.on('data', (chunk) => {
        const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
        if (text) appendChunk(text, 'stdout');
      });

      child.stderr?.on('data', (chunk) => {
        const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
        if (text) appendChunk(text, 'stderr');
      });

      runtimeTimer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        appendChunk(`\n[monitor timed out after ${maxRuntimeSeconds}s]\n`, 'stderr');
        try { killProcessTree(child); } catch {}
      }, maxRuntimeSeconds * 1000);
      runtimeTimer.unref?.();

      child.on('error', (err) => {
        finish({ status: 'failed', detail: `process error: ${err?.message || err}` });
      });

      child.on('close', (code, signal) => {
        if (timedOut) {
          finish({ status: 'killed', detail: `timed out after ${maxRuntimeSeconds}s` });
          return;
        }
        if (cancelledReason !== null) {
          finish({ status: 'killed', detail: cancelledReason || (signal ? `signal: ${signal}` : 'killed') });
          return;
        }
        if (signal) {
          finish({ status: 'killed', detail: `signal: ${signal}` });
          return;
        }
        finish({ status: 'completed', detail: `exit code: ${code ?? 0}` });
      });
    });

    const cancel = (reason = '') => {
      if (settled) return;
      cancelledReason = String(reason || 'cancelled');
      cleanupTimer();
      if (child) {
        try { killProcessTree(child); } catch {}
      }
    };

    return { done, cancel };
  }

  _startFallbackJob(parentSessionId, route, { command, label, shell, maxRuntimeSeconds, wakeupPrompt, notifyOnComplete }) {
    let activeCount = 0;
    for (const j of this.fallbackJobs.values()) {
      if (j.owner === parentSessionId && (j.status === 'running' || j.status === 'stopping')) {
        activeCount += 1;
      }
    }
    if (activeCount >= FALLBACK_MAX_CONCURRENT_PER_OWNER) {
      throw new Error(`当前会话后台监控任务已达上限（${FALLBACK_MAX_CONCURRENT_PER_OWNER}），请先用 dsh_job(action="kill") 结束不需要的任务。`);
    }

    const kind = route.isRemote ? 'ssh-monitor' : 'monitor';
    const id = `${kind}-${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const rec = {
      id,
      kind,
      label,
      owner: parentSessionId,
      status: 'running',
      detail: undefined,
      startedAt: Date.now(),
      finishedAt: undefined,
      chunks: [],
      retainedBytes: 0,
      readIndex: 0,
      lossy: false,
      killedByModel: false,
      notifyOnComplete,
      wakeupPrompt,
      hostLabel: route.label,
      waiters: new Set(),
      cancel: () => {},
    };

    const appendChunk = (text, channel) => {
      if (rec.status === 'completed' || rec.status === 'killed' || rec.status === 'failed') return;
      const bytes = Buffer.byteLength(text, 'utf8');
      rec.chunks.push({ text, channel, bytes });
      rec.retainedBytes += bytes;
      while (rec.retainedBytes > FALLBACK_RING_CAP_BYTES && rec.chunks.length > 1) {
        const dropped = rec.chunks.shift();
        rec.retainedBytes -= dropped.bytes;
        if (rec.readIndex > 0) rec.readIndex -= 1;
        else rec.lossy = true;
      }
    };

    const hooks = this._spawnMonitorProcess(route, command, {
      shell,
      maxRuntimeSeconds,
      appendChunk,
    });
    rec.cancel = hooks.cancel;
    this.fallbackJobs.set(id, rec);

    hooks.done.then((outcome) => {
      if (rec.status === 'completed' || rec.status === 'killed' || rec.status === 'failed') return;
      rec.status = outcome?.status || 'completed';
      rec.detail = outcome?.detail;
      rec.finishedAt = Date.now();
      const hadWaiters = rec.waiters.size > 0;
      for (const fn of [...rec.waiters]) fn();
      rec.waiters.clear();
      if (!hadWaiters && !rec.killedByModel && rec.notifyOnComplete) {
        const unread = rec.chunks.slice(rec.readIndex);
        rec.readIndex = rec.chunks.length;
        const delta = renderChunksDelta(unread, rec.lossy, []);
        rec.lossy = false;
        this._deliverWakeupToOwner(parentSessionId, rec, delta, rec);
      }
    });

    return {
      id,
      kind,
      label,
      status: rec.status,
      startedAt: rec.startedAt,
      hostLabel: route.label,
      cwd: route.cwd,
      backend: 'fallback',
    };
  }

  async jobStart(parentSessionId, args = {}, options = {}) {
    const { agent: owner } = this._assertWritableSession(parentSessionId, '启动后台监控脚本');
    const command = String(args.command || '').trim();
    if (!command) {
      return { ok: false, error: 'command 不能为空。' };
    }

    const parentCwd = owner.session?.header?.cwd || '';
    const parentRoute = this.subagentBridge.resolveRouteForSession(parentSessionId, parentCwd);
    if (!parentRoute?.ok) {
      return { ok: false, error: parentRoute?.reason || '无法解析当前工作区执行路由。' };
    }

    const route = this.subagentBridge._resolveSpawnRoute(parentRoute, args);
    const label = String(args.label || command.split(/\r?\n/)[0] || 'background-monitor').trim().slice(0, 120);
    const rawMaxRuntime = Number(args.max_runtime_seconds);
    const maxRuntimeSeconds = Number.isFinite(rawMaxRuntime) && rawMaxRuntime > 0
      ? Math.min(MAX_JOB_MAX_RUNTIME_SECONDS, Math.max(MIN_JOB_MAX_RUNTIME_SECONDS, Math.round(rawMaxRuntime)))
      : DEFAULT_JOB_MAX_RUNTIME_SECONDS;
    const wakeupPrompt = typeof args.wakeup_prompt === 'string' ? args.wakeup_prompt.trim() : '';
    const notifyOnComplete = args.notify_on_complete !== false;
    const shell = typeof args.shell === 'string' ? args.shell.trim() : 'auto';

    const checkCancellation = await this._approveWrite(parentSessionId, '启动后台监控脚本', JSON.stringify({
      command, host: route.host?.name || route.hostId, cwd: route.cwd, shell, maxRuntimeSeconds, wakeupPrompt,
    }, null, 2), options);
    checkCancellation();
    const jobsSvc = this._getJobsService();
    if (!jobsSvc || typeof jobsSvc.start !== 'function') {
      const started = this._startFallbackJob(parentSessionId, route, {
        command,
        label,
        shell,
        maxRuntimeSeconds,
        wakeupPrompt,
        notifyOnComplete,
      });
      return {
        ok: true,
        job: started,
        message: `已启动后台监控任务 ${started.id}（${route.label} · ${route.cwd}），任务结束时将自动注入本对话。`,
      };
    }

    this._ensureJobControllerForOwner(owner, jobsSvc);
    this._ensureJobsEventSubscription(jobsSvc);

    const startSpec = {
      kind: route.isRemote ? 'ssh-monitor' : 'monitor',
      label,
      owner: owner.id,
      run: (handle) =>
        this._spawnMonitorProcess(route, command, {
          shell,
          maxRuntimeSeconds,
          appendChunk: (text, channel) => {
            try {
              handle.append(text, { channel });
            } catch {}
          },
        }),
    };

    let jobId;
    try {
      jobId = jobsSvc.start(startSpec);
    } catch (err) {
      if (err?.code === 'JOB_CONTROLLER_UNAVAILABLE' && typeof jobsSvc.attachController === 'function') {
        if (!this.globalControllerDisposer) {
          this.globalControllerDisposer = jobsSvc.attachController('dsh-agent-bridge');
        }
        jobId = jobsSvc.start(startSpec);
      } else {
        throw err;
      }
    }

    this.trackedJobs.set(String(jobId), {
      ownerId: owner.id,
      label,
      hostLabel: route.label,
      wakeupPrompt,
      notifyOnComplete,
      killedByModel: false,
    });

    const view = typeof jobsSvc.get === 'function' ? formatPublicJob(jobsSvc.get(jobId, owner.id)) : { id: jobId, kind: startSpec.kind, label, status: 'running' };
    return {
      ok: true,
      job: {
        ...view,
        hostLabel: route.label,
        cwd: route.cwd,
        maxRuntimeSeconds,
        notifyOnComplete,
        backend: 'dsh-jobs',
      },
      message: `已在 DSH 原生后台作业队列中启动任务 ${jobId}（${route.label} · ${route.cwd}），可在对话结束后继续运行并在完成时自动唤醒当前对话。`,
    };
  }

  jobList(parentSessionId) {
    const jobsSvc = this._getJobsService();
    const list = [];
    if (jobsSvc && typeof jobsSvc.list === 'function') {
      for (const j of jobsSvc.list(parentSessionId) || []) {
        const pub = formatPublicJob(j);
        if (pub) list.push(pub);
      }
    }
    for (const j of this.fallbackJobs.values()) {
      if (j.owner === parentSessionId) {
        list.push(formatPublicJob(j));
      }
    }
    return {
      ok: true,
      jobs: list,
      count: list.length,
    };
  }

  async jobOutput(parentSessionId, args = {}) {
    const jobId = String(args.job_id || '').trim();
    if (!jobId) return { ok: false, error: '缺少 job_id' };

    const wait = Boolean(args.wait);
    const rawTimeout = Number(args.timeout_seconds);
    const waitMs = Number.isFinite(rawTimeout) && rawTimeout > 0
      ? Math.min(MAX_WAIT_SECONDS, Math.max(1, rawTimeout)) * 1000
      : DEFAULT_WAIT_SECONDS * 1000;

    const fb = this.fallbackJobs.get(jobId);
    if (fb) {
      if (fb.owner !== parentSessionId) {
        return { ok: false, error: `任务 ${jobId} 属于其他会话，拒绝访问。` };
      }
      if (wait && (fb.status === 'running' || fb.status === 'stopping')) {
        await new Promise((resolve) => {
          let timer = null;
          const onDone = () => {
            fb.waiters.delete(onDone);
            if (timer) clearTimeout(timer);
            resolve();
          };
          fb.waiters.add(onDone);
          timer = setTimeout(onDone, waitMs);
          timer.unref?.();
        });
      }
      const unread = fb.chunks.slice(fb.readIndex);
      fb.readIndex = fb.chunks.length;
      const lossy = fb.lossy;
      fb.lossy = false;
      return {
        ok: true,
        job: formatPublicJob(fb),
        text: renderChunksDelta(unread, lossy, []),
        lossy,
      };
    }

    const jobsSvc = this._getJobsService();
    if (!jobsSvc || typeof jobsSvc.read !== 'function') {
      return { ok: false, error: `未找到后台任务 ${jobId}` };
    }

    if (wait && typeof jobsSvc.wait === 'function') {
      await jobsSvc.wait(jobId, waitMs, parentSessionId);
    }
    const read = jobsSvc.read(jobId, parentSessionId);
    return {
      ok: true,
      job: formatPublicJob(read?.job),
      text: renderChunksDelta(read?.chunks, read?.lossy, read?.job?.output?.spillPaths),
      lossy: Boolean(read?.lossy),
    };
  }

  async jobKill(parentSessionId, args = {}, options = {}) {
    this._assertWritableSession(parentSessionId, '终止后台任务');
    const jobId = String(args.job_id || '').trim();
    const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : 'stopped by agent';
    if (!jobId) return { ok: false, error: '缺少 job_id' };

    const fb = this.fallbackJobs.get(jobId);
    if (fb) {
      if (fb.owner !== parentSessionId) {
        return { ok: false, error: `任务 ${jobId} 属于其他会话，拒绝访问。` };
      }
      if (fb.status === 'completed' || fb.status === 'killed' || fb.status === 'failed') {
        return { ok: true, outcome: 'already-finished', job: formatPublicJob(fb) };
      }
      const checkCancellation = await this._approveWrite(parentSessionId, '终止后台任务', jobId, options);
      checkCancellation();
      fb.killedByModel = true;
      fb.status = 'stopping';
      fb.cancel(reason);
      return { ok: true, outcome: 'cancellation-requested', job: formatPublicJob(fb) };
    }

    const jobsSvc = this._getJobsService();
    if (!jobsSvc || typeof jobsSvc.kill !== 'function') {
      return { ok: false, error: `未找到后台任务 ${jobId}` };
    }

    const checkCancellation = await this._approveWrite(parentSessionId, '终止后台任务', jobId, options);
    checkCancellation();
    const meta = this.trackedJobs.get(jobId);
    if (meta) meta.killedByModel = true;

    const outcome = jobsSvc.kill(jobId, parentSessionId, reason);
    const job = typeof jobsSvc.get === 'function' ? formatPublicJob(jobsSvc.get(jobId, parentSessionId)) : { id: jobId };
    return {
      ok: true,
      outcome: outcome === 'already-finished' ? 'already-finished' : 'cancellation-requested',
      job,
    };
  }

  dispose() {
    this.approvalAbort.abort();
    for (const dispose of this.ownerControllerDisposers.values()) {
      try { dispose?.(); } catch {}
    }
    this.ownerControllerDisposers.clear();
    if (this.eventsDisposer) {
      try { this.eventsDisposer(); } catch {}
      this.eventsDisposer = null;
    }
    if (this.globalControllerDisposer) {
      try { this.globalControllerDisposer(); } catch {}
      this.globalControllerDisposer = null;
    }
    this.subscribedJobsSvc = null;
    this.trackedJobs.clear();
    for (const fb of this.fallbackJobs.values()) {
      fb.killedByModel = true;
      try { fb.cancel('bridge disposed'); } catch {}
    }
    this.fallbackJobs.clear();
  }
}
