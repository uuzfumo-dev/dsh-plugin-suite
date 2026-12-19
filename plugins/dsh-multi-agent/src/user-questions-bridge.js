/**
 * Shared DSH `ctx.userQuestions` bridge for external agent approvals and
 * structured user-input prompts.
 *
 * Provides:
 *  - Per-session FIFO serialization so parallel tool approvals / questions
 *    never collide on DSH's single pending-interaction composer slot.
 *  - Accurate abort (`ASK_ABORTED` / `signal.aborted`) vs user dismissal
 *    (`ASK_CANCELLED`) vs unexpected service error classification.
 *  - Compact, human-readable bilingual (`en` + `zh`) approval card metadata
 *    conforming to `@deepseek-ai/dsh-user-questions` `intent.kind === 'approval'`
 *    (`subject: { name, icon? }`, `display: { question, detail, approve }`).
 */

const sessionQuestionChains = new Map(); // sessionKey -> Promise<void>

/**
 * Serialize all `userQuestions.ask` calls belonging to the same DSH session
 * so concurrent approvals or `ask_question` prompts are shown one at a time.
 */
export function enqueueSessionQuestion(sessionKey, taskFn) {
  const key = String(sessionKey || '__default__');
  const prev = sessionQuestionChains.get(key);
  let run;
  if (!prev) {
    try {
      run = Promise.resolve(taskFn());
    } catch (err) {
      run = Promise.reject(err);
    }
  } else {
    run = prev.then(() => taskFn(), () => taskFn());
  }
  const tail = run.then(() => {}, () => {});
  sessionQuestionChains.set(key, tail);
  tail.finally(() => {
    if (sessionQuestionChains.get(key) === tail) {
      sessionQuestionChains.delete(key);
    }
  });
  return run;
}

export function isAbortError(err, signal = null) {
  if (signal?.aborted) return true;
  const code = String(err?.code || '').trim().toUpperCase();
  if (code === 'ASK_ABORTED' || code === 'ABORT_ERR' || code === 'ABORTED') return true;
  if (err?.name === 'AbortError') return true;
  return false;
}

export function isUserDismissError(err) {
  const code = String(err?.code || '').trim().toUpperCase();
  return code === 'ASK_CANCELLED' || code === 'CANCELLED';
}

function truncateText(text, maxLen = 400) {
  const s = String(text ?? '').trim();
  if (!s) return '';
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

function parseInputObject(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
}

const IGNORED_APPROVAL_KEYS = new Set([
  'WaitMsBeforeAsync',
  'waitMsBeforeAsync',
  'SafeToAutoRun',
  'safeToAutoRun',
  'Blocking',
  'blocking',
  'IsDaemon',
  'isDaemon',
  'NotificationTimeoutSeconds',
  'notificationTimeoutSeconds',
  'toolSummary',
  'tool_summary',
  '_meta',
]);

/**
 * Format an Antigravity ACP `toolCall` into a concise, readable summary
 * (command/cwd, target file, or compact key=value args) without dumping raw
 * boilerplate JSON into the approval card.
 */
export function formatCompactAcpApprovalDetail(toolCall) {
  const obj = parseInputObject(toolCall?.rawInput ?? toolCall?.args);
  const title = typeof toolCall?.title === 'string' ? toolCall.title.trim() : '';

  if (obj) {
    const cmd = obj.CommandLine || obj.command || obj.cmd;
    if (typeof cmd === 'string' && cmd.trim()) {
      const lines = [truncateText(cmd, 360)];
      const cwd = obj.Cwd || obj.cwd;
      if (typeof cwd === 'string' && cwd.trim()) {
        lines.push(`cwd: ${truncateText(cwd, 180)}`);
      }
      return {
        en: lines.join('\n'),
        zh: lines.join('\n'),
      };
    }

    const filePath = obj.TargetFile || obj.Path || obj.path || obj.file_path || obj.AbsolutePath || obj.DirectoryPath;
    if (typeof filePath === 'string' && filePath.trim()) {
      const lines = [truncateText(filePath, 260)];
      const summary = obj.Description || obj.Instruction || obj.Summary;
      if (typeof summary === 'string' && summary.trim()) {
        lines.push(truncateText(summary, 200));
      }
      return {
        en: lines.join('\n'),
        zh: lines.join('\n'),
      };
    }

    const pairs = [];
    for (const [k, v] of Object.entries(obj)) {
      if (IGNORED_APPROVAL_KEYS.has(k) || v === undefined || v === null || v === '') continue;
      const rendered = typeof v === 'string'
        ? truncateText(v.replace(/\s+/g, ' '), 120)
        : truncateText(JSON.stringify(v), 120);
      pairs.push(`${k}: ${rendered}`);
      if (pairs.length >= 4) break;
    }
    if (pairs.length > 0) {
      const text = truncateText(pairs.join('\n'), 420);
      return { en: text, zh: text };
    }
  }

  if (typeof toolCall?.rawInput === 'string' && toolCall.rawInput.trim()) {
    const text = truncateText(toolCall.rawInput, 360);
    return { en: text, zh: text };
  }
  if (title) {
    const text = truncateText(title, 260);
    return { en: text, zh: text };
  }
  const fallbackName = String(toolCall?.name || toolCall?.kind || 'tool').trim();
  return {
    en: `Tool: ${fallbackName}`,
    zh: `工具：${fallbackName}`,
  };
}

/**
 * Build a compliant `@deepseek-ai/dsh-user-questions` approval question item
 * with bilingual `intent.display` (for native `conversation.approval.card`
 * rendering) and crisp, non-duplicated option descriptions (for TUI / fallback
 * `QuestionFlow` rendering).
 */
export function buildApprovalQuestionItem({
  id,
  header,
  questionEn,
  questionZh,
  detailEn,
  detailZh,
  subjectName,
  allowAlways = false,
  approveEn = 'Allow once',
  approveZh = '允许一次',
}) {
  const qEn = truncateText(questionEn || 'Allow this action?', 220);
  const qZh = truncateText(questionZh || qEn, 220);
  const dEn = truncateText(detailEn || qEn, 800);
  const dZh = truncateText(detailZh || dEn, 800);

  const options = [
    { label: 'Allow', description: 'Approve this request once' },
    { label: 'Deny', description: 'Reject this request' },
  ];
  if (allowAlways) {
    options.push(
      { label: 'Always', description: 'Approve similar requests in this session' },
      { label: 'Never', description: 'Reject similar requests in this session' },
    );
  }

  return {
    id,
    ...(header ? { header } : {}),
    question: qEn,
    detail: dEn,
    options,
    intent: {
      kind: 'approval',
      approve: 'Allow',
      reject: 'Deny',
      ...(allowAlways ? { remember: { approve: 'Always', reject: 'Never' } } : {}),
      subject: { name: truncateText(subjectName || header || id, 120) },
      display: {
        question: { en: qEn, zh: qZh },
        detail: { en: dEn, zh: dZh },
        ...(!allowAlways ? { approve: { en: approveEn, zh: approveZh } } : {}),
      },
    },
  };
}

/**
 * Execute a serialized DSH approval prompt with proper block flushing and
 * accurate abort/dismiss/error classification.
 *
 * Returns one of:
 *  - `{ outcome: 'always' }`
 *  - `{ outcome: 'allow' }`
 *  - `{ outcome: 'deny', dismissed?: boolean }`
 *  - `{ outcome: 'aborted', error?: Error }`
 *  - `{ outcome: 'error', error: Error }`
 */
export async function askBridgeApproval({
  userQuestions,
  agent,
  signal,
  sessionId,
  beforeAsk,
  question,
  logger = console,
}) {
  if (!userQuestions || typeof userQuestions.ask !== 'function') {
    return { outcome: 'error', error: new Error('userQuestions service unavailable') };
  }
  const key = sessionId || agent?.id || agent?.session?.id || '__default__';
  return enqueueSessionQuestion(key, async () => {
    if (signal?.aborted) {
      return { outcome: 'aborted' };
    }
    try {
      beforeAsk?.();
    } catch {}
    try {
      const answer = await userQuestions.ask({
        agent,
        signal,
        questions: [question],
      });
      if (signal?.aborted) {
        return { outcome: 'aborted' };
      }
      const selected = answer?.answers?.[0]?.selected;
      if (Array.isArray(selected) && selected.length === 1) {
        if (selected[0] === 'Always') return { outcome: 'always' };
        if (selected[0] === 'Allow') return { outcome: 'allow' };
        if (selected[0] === 'Never') return { outcome: 'deny', remembered: true };
      }
      return { outcome: 'deny' };
    } catch (err) {
      if (isAbortError(err, signal)) {
        return { outcome: 'aborted', error: err };
      }
      if (isUserDismissError(err)) {
        return { outcome: 'deny', dismissed: true };
      }
      const code = err?.code ? ` (${err.code})` : '';
      logger?.warn?.(
        `[dsh-agent-bridge] userQuestions.ask approval failed${code}: ${err?.message || err}`
      );
      return { outcome: 'error', error: err };
    }
  });
}

/**
 * Execute a serialized DSH structured user-input prompt (`ask_question` /
 * `requestUserInput`) sharing the same per-session queue as approvals.
 */
export async function askBridgeUserInput({
  userQuestions,
  agent,
  signal,
  sessionId,
  beforeAsk,
  questions,
  logger = console,
}) {
  if (!userQuestions || typeof userQuestions.ask !== 'function') {
    return { ok: false, aborted: false, error: new Error('userQuestions service unavailable') };
  }
  const key = sessionId || agent?.id || agent?.session?.id || '__default__';
  return enqueueSessionQuestion(key, async () => {
    if (signal?.aborted) {
      return { ok: false, aborted: true };
    }
    try {
      beforeAsk?.();
    } catch {}
    try {
      const answer = await userQuestions.ask({
        agent,
        signal,
        questions,
      });
      if (signal?.aborted) {
        return { ok: false, aborted: true };
      }
      return { ok: true, aborted: false, answer };
    } catch (err) {
      if (isAbortError(err, signal)) {
        return { ok: false, aborted: true, error: err };
      }
      const code = err?.code ? ` (${err.code})` : '';
      logger?.warn?.(
        `[dsh-agent-bridge] userQuestions.ask input failed${code}: ${err?.message || err}`
      );
      return { ok: false, aborted: false, error: err };
    }
  });
}
