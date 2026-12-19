import os from 'node:os';
import { createFileLinkStreamFilter } from '../file-links.js';
import { AcpProcessClient, DEFAULT_ANTIGRAVITY_MODELS } from './acp-client.js';
import { ENGINE_CAPABILITIES } from './capabilities.js';
import {
  AsyncQueue,
  buildAgentTranscriptSnapshot,
  btwParentAgent,
  createContextWindowReporter,
  disposeAllDriverHosts,
  disposeDriverHost,
  ensureDriverIdleSweeper,
  extractCommittedUserTurnHashes,
  extractLatestUserPrompt,
  extractPriorMessagesTranscript,
  extractPriorUserTurnHashes,
  extractPurposeTitle,
  filterVisibleCatalog,
  flushPendingHostDispose,
  getDriverRuntimeStatus,
  hasActiveTurnsForHost,
  isConversationRewound,
  pickDefaultModelSelection,
  readDriverLifecycleConfig,
  recordLearnedContextWindow,
  resolveDriverRoute,
  startHostClient,
  sweepIdleDriverHosts,
  toNonNegInt,
  touchDriverActivity,
  uncachedPromptTokens,
} from './driver-runtime.js';
import {
  isAutoApprovePermission,
  isFailClosedNoPrompt,
  isFullAccessPermission,
  resolveAcpModeForAgent,
} from '../permission-bridge.js';
import { MCP_TOOLS } from '../mcp-tools.js';
import { prepareMainChatAttachments } from '../attachments-bridge.js';
import {
  askBridgeApproval,
  askBridgeUserInput,
  buildApprovalQuestionItem,
  formatCompactAcpApprovalDetail,
} from '../user-questions-bridge.js';
import {
  buildAcpToolEvent,
  createTurnToolTracker,
  formatPlainToolTrajectory,
  normalizeToolStatus,
  resolveAppendPluginRecord,
  retainToolOutputTail,
  scheduleToolOutput,
} from '../tool-trajectory.js';

export function isAskQuestionToolName(rawName = '') {
  const n = String(rawName || '').trim().toLowerCase();
  return n === 'ask_question' || n === 'ask_user_question' || n === 'request_user_input';
}

export function extractAcpAskQuestions(update) {
  const input = update?.rawInput ?? update?.args;
  if (!input || typeof input !== 'object') return [];
  let raw = input.questions;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  return Array.isArray(raw) ? raw : [];
}

/**
 * Map Antigravity ACP `ask_question` items into DSH native `ctx.userQuestions.ask`
 * `.strict()` schema (zero custom popup UI; 100% native DSH question card).
 */
export function mapAcpQuestionsToDsh(rawQuestions = []) {
  const list = Array.isArray(rawQuestions) ? rawQuestions : [];
  const validCount = list.filter((q) => q && typeof q === 'object' && String(q.question || '').trim()).length;
  const seenIds = new Set();
  const out = [];
  for (let idx = 0; idx < list.length; idx++) {
    const q = list[idx];
    if (!q || typeof q !== 'object') continue;
    const questionText = String(q.question || '').trim();
    if (!questionText) continue;
    const rawOpts = Array.isArray(q.options) ? q.options : [];
    const options = rawOpts
      .map((opt) => {
        if (typeof opt === 'string') {
          const label = opt.trim();
          return label ? { label } : null;
        }
        if (opt && typeof opt === 'object' && typeof opt.label === 'string' && opt.label.trim()) {
          const desc = typeof opt.description === 'string' && opt.description.trim()
            ? opt.description.trim()
            : undefined;
          return desc ? { label: opt.label.trim(), description: desc } : { label: opt.label.trim() };
        }
        return null;
      })
      .filter(Boolean);
    const header = String(q.header || (validCount > 1 ? `Question ${out.length + 1}/${validCount}` : 'Confirmation')).trim();
    const isMulti = Boolean(q.is_multi_select || q.multiSelect || q.multi_select);
    const baseId = String(q.id || `acp-q-${out.length + 1}`).trim() || `acp-q-${out.length + 1}`;
    let uniqueId = baseId;
    let suffix = 2;
    while (seenIds.has(uniqueId)) {
      uniqueId = `${baseId}-${suffix++}`;
    }
    seenIds.add(uniqueId);
    out.push({
      id: uniqueId,
      ...(header ? { header } : {}),
      question: questionText,
      ...(options.length > 0 ? { options } : {}),
      ...(isMulti ? { multiSelect: true } : {}),
    });
  }
  return out;
}

/**
 * Format DSH native `userQuestions.ask` answer batch into a clear, unambiguous
 * continuation prompt for `agy acp` (handles single- and multi-question batches).
 */
export function formatDshAnswersForAcp(dshQuestions = [], answerResult = null) {
  const answers = Array.isArray(answerResult?.answers) ? answerResult.answers : [];
  const byId = new Map();
  for (const a of answers) {
    if (a?.id) byId.set(String(a.id), a);
  }

  const resolved = dshQuestions.map((q, idx) => {
    const ans = byId.get(String(q.id)) || answers[idx] || null;
    const parts = [];
    if (Array.isArray(ans?.selected)) {
      for (const s of ans.selected) {
        const clean = String(s || '').trim();
        if (clean) parts.push(clean);
      }
    }
    if (typeof ans?.custom === 'string' && ans.custom.trim()) {
      parts.push(ans.custom.trim());
    }
    return {
      question: q.question,
      answerText: parts.length > 0 ? parts.join('；') : '（用户跳过此问题）',
    };
  });

  if (resolved.length === 1) {
    return resolved[0].answerText;
  }
  return resolved
    .map((item, idx) => {
      const qShort = item.question.length > 48 ? `${item.question.slice(0, 47)}…` : item.question;
      return `Q${idx + 1} (${qShort}): ${item.answerText}`;
    })
    .join('\n');
}

export function formatQuestionsAsMarkdownFallback(dshQuestions = []) {
  const blocks = [];
  for (let i = 0; i < dshQuestions.length; i++) {
    const q = dshQuestions[i];
    const lines = [`**${dshQuestions.length > 1 ? `问题 ${i + 1}：` : ''}${q.question}**`];
    if (Array.isArray(q.options) && q.options.length > 0) {
      q.options.forEach((opt, idx) => {
        lines.push(`${idx + 1}. ${opt.label}${opt.description ? ` — ${opt.description}` : ''}`);
      });
    }
    blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n');
}

export const ANTIGRAVITY_PROVIDER_ID = 'antigravity';
export const ANTIGRAVITY_PROVIDER_NAME = 'Antigravity';

const BUILTIN_ACP_SLASH_COMMANDS = [
  'plan',
  'goal',
  'compact',
  'grill-me',
  'learn',
  'boost',
  'schedule',
  'browser',
  'teamwork',
  'swarm',
  'run-workflow',
];

/**
 * Prevent `agy acp`'s prompt-wide slash-command scanner from injecting workflow
 * metadata (such as `<PLAN>` or `<SWARM>`) when `/plan` or other command names
 * appear inside a `/btw` question or quoted conversation transcript.
 *
 * Inserts a zero-width space (`\u200B`) after `/` for known command tokens only,
 * leaving file paths (e.g. `/plan/notes.md`, `foo/plan`) untouched and staying
 * completely transparent to the model.
 */
export function neutralizeSlashCommandsForBtw(text, extraCommands = []) {
  if (!text || typeof text !== 'string') return text || '';
  const names = new Set(BUILTIN_ACP_SLASH_COMMANDS);
  for (const raw of extraCommands || []) {
    const n = typeof raw === 'string'
      ? raw.trim().toLowerCase()
      : (typeof raw?.name === 'string' ? raw.name.trim().toLowerCase() : '');
    if (n && /^[a-z][a-z0-9_-]*$/.test(n)) names.add(n);
  }
  const escaped = [...names]
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (escaped.length === 0) return text;
  const re = new RegExp(`(?<![A-Za-z0-9_.:/-])/(${escaped.join('|')})(?![A-Za-z0-9_/-])`, 'gi');
  return text.replace(re, '/\u200B$1');
}

const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT_LABELS = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
};

export function parseEffortFromModel(m) {
  const id = String(m?.modelId || '');
  const match = id.match(/^(.*)-(low|medium|high|xhigh|max)$/);
  if (!match) return { baseId: id, effort: null, baseName: m?.name || id };
  const baseId = match[1];
  const effort = match[2];
  const baseName =
    String(m?.name || baseId)
      .replace(/\s*\((Low|Medium|High|XHigh|Extra|Max)\)\s*$/i, '')
      .trim() || baseId;
  return { baseId, effort, baseName };
}

export {
  toNonNegInt,
  uncachedPromptTokens,
  createContextWindowReporter,
  extractCommittedUserTurnHashes,
  extractPriorUserTurnHashes,
  isConversationRewound,
  extractLatestUserPrompt,
  extractPriorMessagesTranscript,
  extractPurposeTitle,
};

const AGY_TOS_403_RE =
  /\b(?:TOS_VIOLATION|ACCOUNT_SUSPENDED|VALIDATION_REQUIRED)\b|(?:(?:status|code|http|error)\s*[:=]?\s*403\b|\b403\b[^\n]{0,120}(?:forbidden|tos|violation|denied|suspended|policy|region|country|permission_denied))|\bPERMISSION_DENIED\b[^\n]{0,120}(?:403|tos|violation|account|region|policy|forbidden)/i;
const AGY_QUOTA_429_RE =
  /\b(?:RESOURCE_EXHAUSTED|RATE_LIMIT_EXCEEDED|MODEL_CAPACITY_EXHAUSTED|QUOTA_EXCEEDED)\b|(?:(?:status|code|http|error)\s*[:=]?\s*429\b|\b429\b[^\n]{0,120}(?:too many requests|rate limit|quota|exhausted|capacity))/i;

/**
 * Conservatively classify Antigravity RPC / `agy` stderr errors (403 TOS/account
 * restriction vs 429 quota/rate exhaustion) without touching assistant message text
 * or auto-cancelling active turns.
 */
export function classifyAntigravityError(err, stderrText = '') {
  const parts = [];
  const rawMsg = typeof err?.message === 'string' ? err.message.trim() : String(err || '').trim();
  if (rawMsg) parts.push(rawMsg);
  if (err?.rpcError && typeof err.rpcError === 'object') {
    try { parts.push(JSON.stringify(err.rpcError).slice(0, 2000)); } catch {}
  }
  const cleanStderr = typeof stderrText === 'string' ? stderrText.trim() : '';
  if (cleanStderr) parts.push(cleanStderr.slice(-1500));
  const combined = parts.join('\n');
  if (!combined) return null;

  const detail = rawMsg.replace(/\s+/g, ' ').slice(0, 240);
  if (AGY_TOS_403_RE.test(combined)) {
    return {
      kind: 'tos_violation',
      code: 'AUTH',
      message: `403 / Account or TOS restriction (TOS_VIOLATION). Verify your Google account status, exit region, or re-sign in under Settings -> External Agents. / 403 账号风控或服务条款受限，请检查账号状态、网络出口地区或在「设置 → 外部 Agent」重新登录。${detail ? ` (${detail})` : ''}`,
    };
  }
  if (AGY_QUOTA_429_RE.test(combined)) {
    return {
      kind: 'rate_limit',
      code: 'RATE_LIMIT',
      message: `429 / Quota or rate limit exhausted (RESOURCE_EXHAUSTED). Wait briefly, switch models/accounts, or check your quota. / 429 配额或速率受限（RESOURCE_EXHAUSTED），请稍后重试或切换模型/账号。${detail ? ` (${detail})` : ''}`,
    };
  }
  return null;
}

export function inferAntigravityContextWindow(modelId, explicitWindow = null) {
  const window = toNonNegInt(explicitWindow);
  if (window > 0) return window;
  const id = String(modelId || '').toLowerCase();
  if (/claude/.test(id)) return /(?:^|[-_])(?:1m|1000k)(?:$|[-_])/.test(id) ? 1000000 : 200000;
  if (/gpt-oss/.test(id)) return 128000;
  if (/^gpt-/.test(id)) return 400000;
  return 1048576; // Gemini and unknown Antigravity models
}

export function buildGroupedCatalog(rawModels) {
  const groups = new Map();
  for (const m of rawModels || []) {
    if (!m?.modelId) continue;
    const { baseId, effort, baseName } = parseEffortFromModel(m);
    const contextWindow = [m.contextWindow, m.contextLength, m.maxInputTokens,
      m.maxContextTokens, m.inputTokenLimit, m.context_window]
      .map(toNonNegInt).find((size) => size > 0);
    let g = groups.get(baseId);
    if (!g) {
      g = { id: baseId, name: baseName, compositeByEffort: new Map() };
      groups.set(baseId, g);
    }
    if (effort) {
      g.compositeByEffort.set(effort, m.modelId);
    } else {
      g.hasBaseModel = true;
      g.name = baseName;
    }
    if (contextWindow !== undefined && (!effort || g.contextWindow === undefined)) {
      g.contextWindow = contextWindow;
    }
  }

  const result = [];
  for (const g of groups.values()) {
    const context = g.contextWindow ? { contextWindow: g.contextWindow } : {};
    if (g.compositeByEffort.size > 1 || (g.hasBaseModel && g.compositeByEffort.size === 1)) {
      const sortedEfforts = [...g.compositeByEffort.keys()].sort(
        (a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b)
      );
      const defaultEffort = sortedEfforts.includes('high')
        ? 'high'
        : sortedEfforts[sortedEfforts.length - 1];
      result.push({
        id: g.id,
        name: g.name,
        efforts: sortedEfforts.map((eid) => ({ id: eid, name: EFFORT_LABELS[eid] || eid })),
        defaultEffort,
        compositeByEffort: new Map(sortedEfforts.map((eid) => [eid, g.compositeByEffort.get(eid)])),
        ...context,
      });
    } else if (g.compositeByEffort.size === 1) {
      const [[onlyEffort, onlyComposite]] = [...g.compositeByEffort.entries()];
      result.push({
        id: onlyComposite,
        name: `${g.name} (${EFFORT_LABELS[onlyEffort] || onlyEffort})`,
        efforts: null,
        defaultEffort: undefined,
        compositeByEffort: null,
        ...context,
      });
    } else {
      result.push({
        id: g.id,
        name: g.name,
        efforts: null,
        defaultEffort: undefined,
        compositeByEffort: null,
        ...context,
      });
    }
  }
  return result;
}

export function normalizeAntigravityTurnUsage({ aggUsage = null, latestUsageUpdate = null } = {}) {
  let inputTokens = toNonNegInt(aggUsage?.inputTokens);
  const outputTokens = toNonNegInt(aggUsage?.outputTokens);
  let cacheReadTokens = toNonNegInt(aggUsage?.cacheReadTokens);
  let cacheWriteTokens = toNonNegInt(aggUsage?.cacheWriteTokens);
  const reasoningTokens = toNonNegInt(aggUsage?.reasoningTokens);
  let totalTokens = toNonNegInt(aggUsage?.totalTokens);
  const used = toNonNegInt(latestUsageUpdate?.used);
  if (used > 0) {
    const billedPrompt = inputTokens + cacheReadTokens + cacheWriteTokens;
    // Project billed cache proportions onto the current context occupancy.
    if (billedPrompt > 0) {
      cacheReadTokens = Math.min(used, Math.round(used * (cacheReadTokens / billedPrompt)));
      cacheWriteTokens = Math.min(used - cacheReadTokens, Math.round(used * (cacheWriteTokens / billedPrompt)));
    }
    inputTokens = Math.max(0, used - cacheReadTokens - cacheWriteTokens);
    totalTokens = toNonNegInt(used + outputTokens);
  } else if (!(inputTokens || outputTokens || cacheReadTokens || cacheWriteTokens || reasoningTokens || totalTokens)) {
    return null;
  }

  return {
    inputTokens,
    outputTokens,
    ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
    ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
    ...(totalTokens > 0 ? { totalTokens } : {}),
  };
}

function truncateInline(text, maxLen = 200) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function extractToolTarget(update) {
  if (Array.isArray(update?.locations) && update.locations.length > 0) {
    const first = update.locations[0];
    if (typeof first?.path === 'string' && first.path.trim()) {
      const lineSuffix = typeof first.line === 'number' ? `:${first.line}` : '';
      return truncateInline(`${first.path.trim()}${lineSuffix}`, 140);
    }
  }

  const input = update?.rawInput ?? update?.args;
  if (input && typeof input === 'object') {
    const targetKeys = [
      'command',
      'CommandLine',
      'cmd',
      'path',
      'file_path',
      'filePath',
      'AbsolutePath',
      'TargetFile',
      'SearchPath',
      'DirectoryPath',
      'url',
      'Url',
      'query',
      'Query',
    ];
    for (const k of targetKeys) {
      if (typeof input[k] === 'string' && input[k].trim()) {
        return truncateInline(input[k], 140);
      }
    }
  }

  if (typeof update?.title === 'string' && update.title.trim()) {
    return truncateInline(update.title, 140);
  }
  return '';
}

function extractToolResultSnippet(update) {
  if (update?.error) {
    const errText = typeof update.error === 'string'
      ? update.error
      : update.error.message || JSON.stringify(update.error);
    return truncateInline(errText, 220);
  }

  if (Array.isArray(update?.content)) {
    const texts = [];
    for (const item of update.content) {
      if (!item) continue;
      if (item.type === 'text' && item.text) texts.push(item.text);
      else if (item.type === 'content' && item.content?.type === 'text' && item.content.text) {
        texts.push(item.content.text);
      } else if (item.type === 'diff' && item.path) {
        texts.push(`diff ${item.path}`);
      }
    }
    if (texts.length > 0) return truncateInline(texts.join(' '), 220);
  }

  if (typeof update?.rawOutput === 'string' && update.rawOutput.trim()) {
    return truncateInline(update.rawOutput, 220);
  }
  if (update?.rawOutput && typeof update.rawOutput === 'object') {
    const candidate = update.rawOutput.error || update.rawOutput.stderr || update.rawOutput.message || update.rawOutput.stdout;
    if (typeof candidate === 'string' && candidate.trim()) {
      return truncateInline(candidate, 220);
    }
  }
  return '';
}

/**
 * Deterministic, protocol-only structured trajectory formatter (clean emoji-free fallback
 * for `/btw` sidebar drawer and callers without a DSH session event log).
 */
export function formatToolTrajectoryEntry(update) {
  return formatPlainToolTrajectory(buildAcpToolEvent(update));
}

export function formatToolApprovalDetail(toolCall) {
  return formatCompactAcpApprovalDetail(toolCall).en;
}

const READ_ONLY_BTW_TOOL_NAMES = new Set([
  'read_file',
  'view_file',
  'view_file_outline',
  'view_code_item',
  'list_dir',
  'find_by_name',
  'grep_search',
  'search_web',
  'read_resource',
  'list_resources',
  'glob',
  'grep',
  'read',
  'ls',
]);

const READ_ONLY_BTW_TOOL_KINDS = new Set(['read', 'search']);

const TRUSTED_DSH_MCP_TOOL_RE = /^(?:mcp_dsh-subagents(?:_[0-9a-f]{8})?_|dsh-subagents(?:_[0-9a-f]{8})?\/)?(dsh_(?:list_targets|spawn_subagent|wait_subagent|send_subagent_message|list_subagents|schedule|job))$/i;
const READ_ONLY_DSH_MCP_ACTIONS = new Set([
  'dsh_list_targets',
  'dsh_list_subagents',
  'dsh_wait_subagent',
]);
const AUTO_APPROVE_DSH_MCP_ACTIONS = new Set([
  'dsh_list_targets',
  'dsh_spawn_subagent',
  'dsh_wait_subagent',
  'dsh_send_subagent_message',
  'dsh_list_subagents',
]);

function readDshMcpSubAction(toolCallOrUpdate) {
  let input = toolCallOrUpdate?.rawInput ?? toolCallOrUpdate?.args;
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input);
    } catch {
      return '';
    }
  }
  return input && typeof input === 'object' ? String(input.action || '').trim().toLowerCase() : '';
}

/**
 * Determine whether a trusted `dsh_*` MCP call is strictly read-only (safe in Plan Mode).
 * Fail-Closed: missing or unrecognized `action` on `dsh_schedule` / `dsh_job` returns false.
 */
export function isReadOnlyDshMcpCall(trustedAction, toolCallOrUpdate) {
  const act = String(trustedAction || '').trim().toLowerCase();
  if (!act) return false;
  if (READ_ONLY_DSH_MCP_ACTIONS.has(act)) return true;
  const sub = readDshMcpSubAction(toolCallOrUpdate);
  if (act === 'dsh_schedule') return sub === 'list';
  if (act === 'dsh_job') return sub === 'list' || sub === 'output';
  return false;
}

/**
 * Determine whether a trusted `dsh_*` MCP call is safe to auto-approve in Standard mode.
 * Explicitly returns false for `dsh_job(action='start')` and any missing/unknown `dsh_job`
 * action (Fail-Closed) so arbitrary background shell scripts always prompt in Standard mode.
 */
export function isAutoApproveDshMcpCall(trustedAction, toolCallOrUpdate) {
  const act = String(trustedAction || '').trim().toLowerCase();
  if (!act) return false;
  if (AUTO_APPROVE_DSH_MCP_ACTIONS.has(act)) return true;
  return isReadOnlyDshMcpCall(act, toolCallOrUpdate);
}

/**
 * Extract the trusted `dsh_*` MCP action strictly from structured `toolCall.name`.
 * Never inspects free-form `toolCall.title` so shell commands or arbitrary tools
 * cannot spoof a trusted DSH subagent tool name to bypass approval or Plan mode.
 */
export function extractTrustedDshMcpAction(toolCallOrUpdate) {
  const rawName = String(toolCallOrUpdate?.name || '').trim();
  if (!rawName) return '';
  const m = rawName.match(TRUSTED_DSH_MCP_TOOL_RE);
  return m ? m[1].toLowerCase() : '';
}

const BRIDGED_DSH_MCP_PREFIX_RE = /^(?:mcp_dsh-subagents(?:_[0-9a-f]{8})?_|dsh-subagents(?:_[0-9a-f]{8})?\/)([A-Za-z0-9_.-]{1,128})$/i;

function extractBridgedPluginMcpCall(toolCallOrUpdate, bridgedToolNames) {
  if (!bridgedToolNames || bridgedToolNames.size === 0) return null;
  const rawName = String(toolCallOrUpdate?.name || '').trim();
  if (!rawName) return null;
  const m = rawName.match(BRIDGED_DSH_MCP_PREFIX_RE);
  if (m) {
    const candidate = m[1];
    for (const allowed of bridgedToolNames) {
      if (allowed.toLowerCase() === candidate.toLowerCase()) {
        return {
          action: allowed,
          rawInput: toolCallOrUpdate?.rawInput ?? toolCallOrUpdate?.args,
        };
      }
    }
    return null;
  }
  if (rawName.toLowerCase() === 'call_mcp_tool') {
    let input = toolCallOrUpdate?.rawInput ?? toolCallOrUpdate?.args;
    if (typeof input === 'string') {
      try { input = JSON.parse(input); } catch { input = null; }
    }
    if (input && typeof input === 'object') {
      const serverName = String(input.ServerName || input.serverName || input.server || '').trim().toLowerCase();
      const toolName = String(input.ToolName || input.toolName || input.tool || '').trim();
      if ((serverName === 'dsh-subagents' || /^dsh-subagents_[0-9a-f]{8}$/.test(serverName)) && toolName) {
        for (const allowed of bridgedToolNames) {
          if (allowed.toLowerCase() === toolName.toLowerCase()) {
            return {
              action: allowed,
              rawInput: input.Arguments ?? input.arguments ?? {},
            };
          }
        }
      }
    }
  }
  return null;
}

function canonicalizeValue(val) {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(canonicalizeValue);
  const out = {};
  for (const k of Object.keys(val).sort()) {
    if (val[k] !== undefined) out[k] = canonicalizeValue(val[k]);
  }
  return out;
}

function canonicalJsonKey(val) {
  if (val === null || val === undefined) return '';
  if (typeof val !== 'object') return String(val);
  try {
    return JSON.stringify(canonicalizeValue(val));
  } catch {
    return '';
  }
}

const MCP_ATTRIBUTION_TTL_MS = 120 * 1000;
const MCP_SYNTHETIC_WRAPPER_KEYS = new Set(['toolSummary', 'tool_summary', '_meta']);
const MCP_STRONG_DISCRIMINATING_KEYS = [
  'prompt',
  'message',
  'command',
  'child_id',
  'child_ids',
  'job_id',
  'id',
  'title',
];
const MCP_ALL_DISCRIMINATING_KEYS = [
  ...MCP_STRONG_DISCRIMINATING_KEYS,
  'target',
  'model',
  'action',
  'label',
  'name',
  'workspace',
  'host',
];
const MCP_TOOL_PROP_KEYS = new Map(
  (Array.isArray(MCP_TOOLS) ? MCP_TOOLS : []).map((t) => [
    String(t?.name || '').toLowerCase(),
    new Set(Object.keys(t?.inputSchema?.properties || {})),
  ])
);

function parseRawToolInputObject(rawInput) {
  let obj = rawInput;
  if (typeof obj === 'string') {
    const trimmed = obj.trim();
    if (!trimmed) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  return obj;
}

function normalizeDiscriminatingValue(val) {
  if (val === undefined || val === null) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  return canonicalJsonKey(val);
}

/**
 * Normalize MCP tool arguments for parent-session attribution across ACP
 * (`session/update` `tool_call` / `request_permission`) and MCP (`tools/call`).
 *
 * Strips ACP-injected synthetic UI keys (notably `toolSummary`, which `agy acp`
 * adds to every MCP tool's `rawInput` and strips before forwarding to stdio MCP)
 * and extracts both schema-projected keys and discriminating fields so multi-param
 * concurrent calls match deterministically without losing Fail-Closed isolation.
 */
export function normalizeMcpToolArgs(action = '', rawInput = null) {
  const obj = parseRawToolInputObject(rawInput);
  if (!obj) {
    return { exactKey: '', schemaKey: '', fields: {} };
  }
  const act = String(action || '').trim().toLowerCase();
  const allowedProps = MCP_TOOL_PROP_KEYS.get(act) || null;
  const exactObj = {};
  const schemaObj = {};

  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    if (MCP_SYNTHETIC_WRAPPER_KEYS.has(k)) continue;
    exactObj[k] = v;
    if (!allowedProps || allowedProps.has(k)) {
      if (typeof v === 'string' && v.trim() === '') continue;
      schemaObj[k] = typeof v === 'string' ? v.trim() : v;
    }
  }

  const fields = {};
  for (const dk of MCP_ALL_DISCRIMINATING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(schemaObj, dk)) {
      const norm = normalizeDiscriminatingValue(schemaObj[dk]);
      if (norm) fields[dk] = norm;
    }
  }

  return {
    exactKey: Object.keys(exactObj).length > 0 ? canonicalJsonKey(exactObj) : '',
    schemaKey: Object.keys(schemaObj).length > 0 ? canonicalJsonKey(schemaObj) : '',
    fields,
  };
}

function hasDiscriminatingConflict(recFields = {}, needleFields = {}) {
  for (const k of MCP_ALL_DISCRIMINATING_KEYS) {
    const a = recFields[k];
    const b = needleFields[k];
    if (a && b && a !== b) return true;
  }
  return false;
}

function matchesStrongDiscriminatingFields(recFields = {}, needleFields = {}) {
  if (hasDiscriminatingConflict(recFields, needleFields)) return false;
  let strongMatched = false;
  for (const k of MCP_STRONG_DISCRIMINATING_KEYS) {
    if (recFields[k] && needleFields[k] && recFields[k] === needleFields[k]) {
      strongMatched = true;
    }
  }
  return strongMatched;
}

function isAcpSessionNotFoundError(err) {
  if (!err) return false;
  if (err?.rpcError?.code === -32002) return true;
  const msg = String(err?.message || err || '');
  return /not\s+found|unknown\s+session|does\s+not\s+exist|no\s+such\s+session|invalid\s+session|session.*expired|cannot\s+find/i.test(msg);
}

export function isReadOnlyBtwToolCall(toolCall) {
  if (!toolCall || typeof toolCall !== 'object') return false;
  const rawName = String(toolCall.name || '').trim().toLowerCase();
  const rawKind = String(toolCall.kind || '').trim().toLowerCase();
  // Explicitly never allow shell/command/write/edit/delete tools in /btw
  if (/(edit|write|replace|delete|remove|shell|command|exec|terminal|bash|run_|move|rename|mkdir|create)/i.test(rawName)) {
    return false;
  }
  if (/(edit|write|delete|execute|command|terminal|shell)/i.test(rawKind)) {
    return false;
  }
  if (rawName && READ_ONLY_BTW_TOOL_NAMES.has(rawName)) return true;
  if (!rawName && rawKind && READ_ONLY_BTW_TOOL_KINDS.has(rawKind)) return true;
  return false;
}

export class AntigravityDriver {
  constructor({ ctx, store, hostRunner, authManager, mountManager, subagentBridge = null, logger = console }) {
    this.id = ANTIGRAVITY_PROVIDER_ID;
    this.providerId = ANTIGRAVITY_PROVIDER_ID;
    this.displayName = ANTIGRAVITY_PROVIDER_NAME;
    this.capabilities = ENGINE_CAPABILITIES.antigravity;

    this.ctx = ctx;
    this.store = store;
    this.hostRunner = hostRunner;
    this.authManager = authManager;
    this.mountManager = mountManager;
    this.subagentBridge = subagentBridge;
    this.logger = logger;

    this.clients = new Map(); // hostId -> AcpProcessClient
    this.clientStarts = new Map(); // hostId -> in-flight startup, including SSH retries
    this.loadedInProc = new Set(); // `${hostId}:${acpSessionId}`
    this.activeTurns = new Map(); // acpSessionId -> { dshSessionId, hostId, hostLabel, signal, closeOpenBlocks }
    this.pendingDisposeHosts = new Set(); // hostIds waiting to recycle once active turns drain
    this.btwSideSessions = new Set(); // active /btw ACP sessionIds (their approval cards are asked in the origin conversation)
    this.readOnlyEnforcedSessions = new Set(); // ACP sessions where plan/read-only mode degraded -> fail-closed
    this.sessionLastActiveAt = new Map(); // `${hostId}:${acpSessionId}` -> ms
    this.hostLastActiveAt = new Map(); // hostId -> ms
    this.recentMcpToolCalls = []; // [{ toolCallId, acpSessionId, dshSessionId, hostId, action, exactKey, schemaKey, fields, at }]
    this._mcpRecordWaiters = new Set(); // fn() notified whenever an MCP tool_call is recorded/updated
    this._idleTimer = null;
    this._sweeping = false;
    const cachedCatalog = this.store?.getCachedCatalog?.('antigravity');
    this.rawCatalog = Array.isArray(cachedCatalog?.models) && cachedCatalog.models.length > 0
      ? cachedCatalog.models
      : DEFAULT_ANTIGRAVITY_MODELS;
    this.catalogUpdatedAt = cachedCatalog?.updatedAt ? (Date.parse(cachedCatalog.updatedAt) || 0) : 0;
    this._catalogRefreshPromise = null;
    this.learnedContextWindows = new Map();
    this.availableCommands = [];
    this.onAvailableCommands = null; // optional callback(commands)
  }

  _touchActivity(hostId, acpSessionId = '') {
    touchDriverActivity(this, hostId, acpSessionId, this.sessionLastActiveAt);
  }

  _ensureIdleSweeper() {
    ensureDriverIdleSweeper(this);
  }

  _notifyMcpRecordWaiters() {
    if (this._mcpRecordWaiters.size === 0) return;
    for (const fn of [...this._mcpRecordWaiters]) {
      try { fn(); } catch {}
    }
  }

  _recordMcpToolCall({ toolCallId = '', acpSessionId, dshSessionId, hostId, action, rawInput }) {
    if (!dshSessionId || !action) return;
    const now = Date.now();
    const callId = String(toolCallId || '');
    const normAction = String(action).toLowerCase();
    const norm = normalizeMcpToolArgs(normAction, rawInput);
    if (callId) {
      const existing = this.recentMcpToolCalls.find(
        (r) => r.toolCallId === callId && r.acpSessionId === String(acpSessionId || '') && now - r.at <= MCP_ATTRIBUTION_TTL_MS
      );
      if (existing) {
        if (norm.exactKey) existing.exactKey = norm.exactKey;
        if (norm.schemaKey) existing.schemaKey = norm.schemaKey;
        if (Object.keys(norm.fields).length > 0) {
          existing.fields = { ...(existing.fields || {}), ...norm.fields };
        }
        existing.at = now;
        this._notifyMcpRecordWaiters();
        return;
      }
    }
    this.recentMcpToolCalls.push({
      toolCallId: callId,
      acpSessionId: String(acpSessionId || ''),
      dshSessionId: String(dshSessionId),
      hostId: String(hostId || 'local'),
      action: normAction,
      exactKey: norm.exactKey,
      schemaKey: norm.schemaKey,
      fields: norm.fields,
      at: now,
    });
    if (this.recentMcpToolCalls.length > 60) {
      this.recentMcpToolCalls.splice(0, this.recentMcpToolCalls.length - 60);
    }
    this._notifyMcpRecordWaiters();
  }

  _completeMcpToolCall({ toolCallId = '', acpSessionId = '' }) {
    const callId = String(toolCallId || '');
    if (!callId) return;
    const sid = String(acpSessionId || '');
    for (let i = this.recentMcpToolCalls.length - 1; i >= 0; i--) {
      const rec = this.recentMcpToolCalls[i];
      if (rec.toolCallId === callId && (!sid || rec.acpSessionId === sid)) {
        this.recentMcpToolCalls.splice(i, 1);
      }
    }
  }

  _listLiveParentSessionsForHost(hostId = 'local') {
    const hid = String(hostId || 'local').trim() || 'local';
    const matching = [];
    for (const [acpSid, t] of this.activeTurns.entries()) {
      if (!t?.dshSessionId) continue;
      if (t.signal?.aborted) continue;
      if (this.btwSideSessions.has(acpSid)) continue;
      if (this.subagentBridge?.isChildSession?.(null, t.dshSessionId)) continue;
      if (t.hostId && t.hostId !== hid) continue;
      matching.push(String(t.dshSessionId));
    }
    return [...new Set(matching)];
  }

  resolveActiveToolParentSession({ hostId = 'local', action = '', args = {} } = {}) {
    const hid = String(hostId || 'local').trim() || 'local';
    const act = String(action || '').trim().toLowerCase();
    const now = Date.now();
    const uniqueActive = this._listLiveParentSessionsForHost(hid);

    // 1. Prefer exact recent tool_call owner attribution from ACP `session/update` / `request_permission`
    if (act && this.recentMcpToolCalls.length > 0) {
      const needle = normalizeMcpToolArgs(act, args);
      const freshIndices = [];
      for (let i = 0; i < this.recentMcpToolCalls.length; i++) {
        const rec = this.recentMcpToolCalls[i];
        if (now - rec.at > MCP_ATTRIBUTION_TTL_MS) continue;
        if (rec.hostId !== hid || rec.action !== act) continue;
        if (rec.acpSessionId) {
          const liveTurn = this.activeTurns.get(rec.acpSessionId);
          if (!liveTurn || liveTurn.signal?.aborted) continue;
        }
        freshIndices.push(i);
      }

      // 1a. Exact / schema-normalized args match (ignores ACP-injected `toolSummary` & empty optionals)
      if (needle.exactKey || needle.schemaKey) {
        for (let k = freshIndices.length - 1; k >= 0; k--) {
          const idx = freshIndices[k];
          const rec = this.recentMcpToolCalls[idx];
          if (
            (needle.exactKey && rec.exactKey && rec.exactKey === needle.exactKey) ||
            (needle.schemaKey && rec.schemaKey && rec.schemaKey === needle.schemaKey)
          ) {
            const [consumed] = this.recentMcpToolCalls.splice(idx, 1);
            return consumed.dshSessionId;
          }
        }
      }

      // 1b. Strong discriminating field match (prompt / message / command / child_id / job_id / id / title)
      // handles ACP normalizing or defaulting optional params like `wait: true` or `timeout_seconds`
      if (Object.keys(needle.fields).length > 0) {
        for (let k = freshIndices.length - 1; k >= 0; k--) {
          const idx = freshIndices[k];
          const rec = this.recentMcpToolCalls[idx];
          if (matchesStrongDiscriminatingFields(rec.fields, needle.fields)) {
            const [consumed] = this.recentMcpToolCalls.splice(idx, 1);
            return consumed.dshSessionId;
          }
        }
      }

      // 1c. Sole active caller for this `action` on this host, provided no discriminating
      // field conflicts (covers partial/empty initial `tool_call` rawInput even when another
      // Antigravity session is concurrently active doing unrelated work).
      const uniqueFreshOwners = new Set(freshIndices.map((idx) => this.recentMcpToolCalls[idx].dshSessionId));
      if (uniqueFreshOwners.size === 1) {
        for (let k = freshIndices.length - 1; k >= 0; k--) {
          const idx = freshIndices[k];
          const rec = this.recentMcpToolCalls[idx];
          if (!hasDiscriminatingConflict(rec.fields, needle.fields)) {
            const [consumed] = this.recentMcpToolCalls.splice(idx, 1);
            return consumed.dshSessionId;
          }
        }
      }
    }

    // 2. Deterministic unique active non-aborted, non-child turn on the matching host
    if (uniqueActive.length === 1) return uniqueActive[0];
    return '';
  }

  /**
   * Async wrapper that resolves synchronously in the fast path, and if >1 parent
   * Antigravity session is concurrently active on `hostId`, briefly waits (up to
   * `timeoutMs`) in case the loopback HTTP `/rpc` beat ACP's stdout `tool_call`
   * notification by a few milliseconds.
   */
  async waitForActiveToolParentSession({ hostId = 'local', action = '', args = {}, timeoutMs = 350 } = {}) {
    const immediate = this.resolveActiveToolParentSession({ hostId, action, args });
    if (immediate) return immediate;
    const uniqueActive = this._listLiveParentSessionsForHost(hostId);
    if (uniqueActive.length <= 1 || !action || timeoutMs <= 0) return '';

    return new Promise((resolve) => {
      let done = false;
      let timer = null;
      const finish = (sid) => {
        if (done) return;
        done = true;
        this._mcpRecordWaiters.delete(check);
        if (timer) clearTimeout(timer);
        resolve(sid || '');
      };
      const check = () => {
        const hit = this.resolveActiveToolParentSession({ hostId, action, args });
        if (hit) finish(hit);
      };
      this._mcpRecordWaiters.add(check);
      timer = setTimeout(() => {
        finish(this.resolveActiveToolParentSession({ hostId, action, args }));
      }, timeoutMs);
      timer.unref?.();
    });
  }

  getRuntimeStatus() {
    return getDriverRuntimeStatus(this, 'antigravity');
  }

  async sweepIdle({ now = Date.now(), force = false } = {}) {
    if (this._sweeping) {
      return { closedBtw: 0, closedSessions: 0, disposedHosts: [], skipped: true };
    }
    this._sweeping = true;
    try {
      const lc = readDriverLifecycleConfig(this.store);
      const btwTtlMs = Number(lc.idleBtwTtlMinutes || 0) * 60 * 1000;
      const sessionTtlMs = Number(lc.idleSessionTtlMinutes || 0) * 60 * 1000;
      const hostTtlMs = Number(lc.idleHostTtlMinutes || 0) * 60 * 1000;

      const closedBtw = 0;
      let closedSessions = 0;

      // 1. Close idle loaded ACP sessions (aligned with 30m main / 15m native [BTW] settlement)
      if (force || sessionTtlMs > 0 || btwTtlMs > 0) {
        for (const procKey of [...this.loadedInProc]) {
          const sep = procKey.indexOf(':');
          if (sep <= 0) continue;
          const hostId = procKey.slice(0, sep);
          const acpSessionId = procKey.slice(sep + 1);
          if (this.activeTurns.has(acpSessionId)) continue;
          const isBtw = this.btwSideSessions.has(acpSessionId);
          const ttl = isBtw ? (btwTtlMs || sessionTtlMs) : sessionTtlMs;
          if (!force && ttl <= 0) continue;
          const lastTs = this.sessionLastActiveAt.get(procKey) || 0;
          if (force || (lastTs > 0 && now - lastTs >= ttl)) {
            this.loadedInProc.delete(procKey);
            this.sessionLastActiveAt.delete(procKey);
            this.btwSideSessions.delete(acpSessionId);
            this.readOnlyEnforcedSessions.delete(acpSessionId);
            const client = this.clients.get(hostId);
            if (client?.isAlive?.()) {
              client.setUpdateListener(acpSessionId, null);
              try { await client.closeSession(acpSessionId); } catch {}
            }
            closedSessions++;
          }
        }
      }

      // 2. Reclaim completely idle per-host `agy acp` processes & SSH tunnels
      const disposedHosts = await sweepIdleDriverHosts(this, { now, force, hostTtlMs });

      return { closedBtw, closedSessions, disposedHosts };
    } finally {
      this._sweeping = false;
    }
  }

  isEnabled() {
    return Boolean(this.store.getEngineConfig('antigravity')?.enabled);
  }

  getDefaultSelection() {
    return pickDefaultModelSelection({
      providerId: this.providerId,
      visibleCatalog: this.getVisibleCatalog(),
      engineConfig: this.store.getEngineConfig('antigravity'),
      fallbackModel: 'gemini-4-neon',
      fallbackEffort: 'high',
    });
  }

  providerInfo() {
    return { id: this.providerId, name: this.displayName };
  }

  getGroupedCatalog() {
    return buildGroupedCatalog(this.rawCatalog);
  }

  getVisibleCatalog() {
    return filterVisibleCatalog(this.getGroupedCatalog(), this.store.getEngineConfig('antigravity')?.hiddenModels);
  }

  resolveAcpModelSelection(model, reasoningEffort) {
    const groups = this.getGroupedCatalog();
    const group = groups.find((g) => g.id === model);
    if (group) {
      if (group.compositeByEffort) {
        const effort =
          reasoningEffort && group.compositeByEffort.has(reasoningEffort)
            ? reasoningEffort
            : group.defaultEffort;
        return {
          baseModel: group.id,
          thoughtLevel: effort,
          compositeModelId: group.compositeByEffort.get(effort) || `${group.id}-${effort}`,
        };
      }
      return { baseModel: group.id, thoughtLevel: null, compositeModelId: group.id };
    }
    const parsed = parseEffortFromModel({ modelId: model, name: model });
    if (parsed.effort) {
      return { baseModel: parsed.baseId, thoughtLevel: parsed.effort, compositeModelId: model };
    }
    return { baseModel: model, thoughtLevel: reasoningEffort || null, compositeModelId: model };
  }

  async listModels() {
    if (!this.isEnabled()) return [];
    return this.getVisibleCatalog().map((g) => ({
      provider: this.providerId,
      id: g.id,
      name: g.name,
      inputModalities: ['text', 'image'],
    }));
  }

  _recordLearnedContextWindow(modelId, size) {
    const { baseId } = parseEffortFromModel({ modelId });
    recordLearnedContextWindow(this, baseId, size);
  }

  resolveContextWindow(model) {
    const { baseId } = parseEffortFromModel({ modelId: model });
    const learned = this.learnedContextWindows.get(baseId);
    if (learned !== undefined) return learned;
    const group = this.getGroupedCatalog().find((g) => parseEffortFromModel({ modelId: g.id }).baseId === baseId);
    return inferAntigravityContextWindow(baseId, group?.contextWindow);
  }

  async resolveModel(model) {
    const hit = this.getGroupedCatalog().find((g) => g.id === model);
    return {
      provider: this.providerId,
      id: hit ? hit.id : model,
      name: hit ? hit.name : model,
      inputModalities: ['text', 'image'],
      context: { contextWindow: this.resolveContextWindow(hit ? hit.id : model) },
      ...(hit?.efforts ? { reasoning: { efforts: hit.efforts, defaultEffort: hit.defaultEffort } } : {}),
    };
  }

  _refreshCatalog(availableModels) {
    if (!Array.isArray(availableModels) || availableModels.length === 0) return;
    const catalogKey = (groups) => JSON.stringify(groups, (_key, value) => value instanceof Map ? [...value] : value);
    const prevKey = catalogKey(this.getGroupedCatalog());
    this.rawCatalog = availableModels;
    this.catalogUpdatedAt = Date.now();
    try {
      this.store?.setCachedCatalog?.('antigravity', availableModels);
    } catch {}
    if (prevKey !== catalogKey(this.getGroupedCatalog())) {
      try {
        this.ctx?.emit?.('llm/models-updated', this.providerId);
      } catch {}
    }
  }

  async refreshCatalog({ hostId = 'local', force = false, maxAgeMs = 5 * 60 * 1000 } = {}) {
    if (!this.isEnabled()) return { refreshed: false, reason: 'disabled' };
    if (!force && this.catalogUpdatedAt > 0 && (Date.now() - this.catalogUpdatedAt) < maxAgeMs) {
      return { refreshed: false, reason: 'fresh' };
    }
    if (this._catalogRefreshPromise) return this._catalogRefreshPromise;
    const task = (async () => {
      const host = this.store?.getHost?.(hostId) || this.store?.getHost?.('local');
      if (!host || !this.authManager?.isAuthorizedForRun?.(host, 'antigravity')) {
        return { refreshed: false, reason: 'unauthorized' };
      }
      const cwd = host.type === 'local'
        ? (this.store?.dataDir || os.tmpdir())
        : (this.store?.getMounts?.().find((m) => m.hostId === host.id && m.remotePath)?.remotePath || '/tmp');
      const client = await this._getClient(host, cwd);
      const created = await client.newSession(cwd, []);
      try {
        const models = created?.models?.availableModels;
        if (Array.isArray(models) && models.length > 0) {
          this._refreshCatalog(models);
          this._touchActivity(host.id);
          return { refreshed: true, count: this.getGroupedCatalog().length };
        }
        return { refreshed: false, reason: 'empty' };
      } finally {
        if (created?.sessionId) {
          await client.closeSession(created.sessionId).catch(() => {});
        }
      }
    })();
    this._catalogRefreshPromise = task;
    try {
      return await task;
    } finally {
      if (this._catalogRefreshPromise === task) this._catalogRefreshPromise = null;
    }
  }

  async refreshHostToken(host) {
    const currentHost = this.store?.getHost?.(host?.id || 'local') || host;
    if (!currentHost || !this.authManager?.isAuthorizedForRun?.(currentHost, 'antigravity')) {
      return false;
    }
    const cwd = currentHost.type === 'local'
      ? (this.store?.dataDir || os.tmpdir())
      : (this.store?.getMounts?.().find((m) => m.hostId === currentHost.id && m.remotePath)?.remotePath || '/tmp');
    const client = await this._getClient(currentHost, cwd);
    const created = await client.newSession(cwd, []);
    try {
      const models = created?.models?.availableModels;
      if (Array.isArray(models) && models.length > 0) {
        this._refreshCatalog(models);
      }
      this._touchActivity(currentHost.id);
      return true;
    } finally {
      if (created?.sessionId) {
        await client.closeSession(created.sessionId).catch(() => {});
      }
    }
  }

  _getClient(host, initialCwd = '') {
    return startHostClient(this, host, 'antigravity', (bridgeOptions) => {
      const currentHost = this.store.getHost?.(host.id) || host;
      const authDir = this.store.getAuthDirForHost(currentHost, 'antigravity');
      const resolvedInitialCwd =
        (typeof initialCwd === 'string' && initialCwd.trim()) ||
        (host.type === 'ssh'
          ? (this.store.getMounts().find((m) => m.hostId === host.id && m.remotePath)?.remotePath || '')
          : '');
      const spec = this.hostRunner.buildAcpSpawnSpec({
        host: currentHost,
        engineConfig: this.store.getEngineConfig('antigravity'),
        authDir,
        engine: 'antigravity',
        login: false,
        initialCwd: resolvedInitialCwd,
        ...bridgeOptions,
      });
      const client = new AcpProcessClient({
        command: spec.command,
        args: spec.args,
        env: spec.env,
        cwd: spec.cwd,
        label: `Antigravity (${currentHost.name})`,
        logger: this.logger,
      });
      client.permissionHandler = (params) => this._handlePermission(currentHost.name, params);
      client.userInputHandler = (method, params) => this._handleUserInputRequest(currentHost.name, method, params);
      return client;
    });
  }

  async _handlePermission(hostLabel, params) {
    const options = Array.isArray(params?.options) ? params.options : [];
    const allowOnceOpt =
      options.find((o) => String(o?.kind || '').toLowerCase() === 'allow_once') ||
      options.find(
        (o) =>
          /allow_once/i.test(String(o?.optionId || '')) ||
          (/allow/i.test(String(o?.kind || o?.optionId || '')) && !/always/i.test(String(o?.kind || o?.optionId || '')))
      ) ||
      null;
    const alwaysOpt =
      options.find((o) => String(o?.kind || '').toLowerCase() === 'allow_always') ||
      options.find((o) => /allow_always/i.test(String(o?.optionId || ''))) ||
      null;
    const denyOpt =
      options.find((o) => /^(reject_once|reject_always|reject|deny)$/i.test(String(o?.kind || ''))) ||
      options.find((o) => /reject|deny/i.test(String(o?.kind || o?.optionId || ''))) ||
      null;
    const allowOpt = allowOnceOpt || alwaysOpt;

    const acpSessionId = params?.sessionId;
    // Fail-closed read-only sessions (plan mode could not be applied) silently allow strictly read-only
    // inspection tools and deny all write/command requests without popping a card.
    if (acpSessionId && this.readOnlyEnforcedSessions.has(acpSessionId)) {
      if (isReadOnlyBtwToolCall(params?.toolCall) && allowOpt) {
        return { outcome: 'selected', optionId: allowOpt.optionId };
      }
      return denyOpt ? { outcome: 'selected', optionId: denyOpt.optionId } : { outcome: 'cancelled' };
    }
    const active = acpSessionId ? this.activeTurns.get(acpSessionId) : null;
    const agent = active?.dshSessionId ? this.ctx?.agents?.get?.(active.dshSessionId) : undefined;
    const asker = this._cardSession(acpSessionId, agent);
    const userQuestions = typeof this.ctx?.get === 'function' ? this.ctx.get('userQuestions') : this.ctx?.userQuestions;
    const toolName = params?.toolCall?.name || params?.toolCall?.kind || 'tool';
    const trustedDshAction = extractTrustedDshMcpAction(params?.toolCall);
    const bridgedPluginCall = !trustedDshAction
      ? extractBridgedPluginMcpCall(params?.toolCall, this.subagentBridge?.getBridgedPluginToolNames?.())
      : null;

    if (!agent) {
      return denyOpt ? { outcome: 'selected', optionId: denyOpt.optionId } : { outcome: 'cancelled' };
    }

    // Allow `ask_question` through permission checks (including Plan Mode);
    // interactive prompting is bridged natively via DSH `ctx.userQuestions.ask`.
    if (isAskQuestionToolName(toolName) && allowOpt) {
      return { outcome: 'selected', optionId: allowOpt.optionId };
    }

    const livePerm = resolveAcpModeForAgent(this.ctx, agent);
    const isStrictReadOnly =
      livePerm.preset === 'read-only' || livePerm.sandbox === 'read-only';

    // Strict Fail-Closed read-only guard whenever DSH session is in `read-only` preset.
    // Evaluated BEFORE trusted DSH MCP auto-approve so write/spawn tools cannot execute.
    if (isStrictReadOnly) {
      const isReadOnly = trustedDshAction
        ? isReadOnlyDshMcpCall(trustedDshAction, params?.toolCall)
        : isReadOnlyBtwToolCall(params?.toolCall);
      if (isReadOnly && allowOpt) {
        if (active && trustedDshAction) {
          this._recordMcpToolCall({
            toolCallId: params?.toolCall?.toolCallId,
            acpSessionId,
            dshSessionId: active.dshSessionId,
            hostId: active.hostId || 'local',
            action: trustedDshAction,
            rawInput: params?.toolCall?.rawInput ?? params?.toolCall?.args,
          });
        }
        return { outcome: 'selected', optionId: allowOpt.optionId };
      }
      return denyOpt ? { outcome: 'selected', optionId: denyOpt.optionId } : { outcome: 'cancelled' };
    }

    // DSH soft Plan Mode (`planActive === true` without `read-only` preset):
    // allow strictly read-only tools & read-only DSH MCP calls automatically, deny
    // mutating DSH MCP calls (`dsh_spawn_subagent`, `dsh_job(start)`, `dsh_schedule(create)`),
    // and prompt the user for shell/research commands instead of silently deadlocking.
    if (livePerm.planActive === true) {
      if (trustedDshAction) {
        if (isReadOnlyDshMcpCall(trustedDshAction, params?.toolCall) && allowOpt) {
          if (active) {
            this._recordMcpToolCall({
              toolCallId: params?.toolCall?.toolCallId,
              acpSessionId,
              dshSessionId: active.dshSessionId,
              hostId: active.hostId || 'local',
              action: trustedDshAction,
              rawInput: params?.toolCall?.rawInput ?? params?.toolCall?.args,
            });
          }
          return { outcome: 'selected', optionId: allowOpt.optionId };
        }
        return denyOpt ? { outcome: 'selected', optionId: denyOpt.optionId } : { outcome: 'cancelled' };
      }
      if (isReadOnlyBtwToolCall(params?.toolCall) && allowOpt) {
        return { outcome: 'selected', optionId: allowOpt.optionId };
      }
      // Fall through to user approval prompt (never auto-approve writes/commands in Plan Mode)
    } else {
      // Record attribution before forwarding trusted MCP calls. The loopback automation
      // bridge enforces live permissions and asks for approval before executing writes.
      if (active && trustedDshAction) {
        this._recordMcpToolCall({
          toolCallId: params?.toolCall?.toolCallId,
          acpSessionId,
          dshSessionId: active.dshSessionId,
          hostId: active.hostId || 'local',
          action: trustedDshAction,
          rawInput: params?.toolCall?.rawInput ?? params?.toolCall?.args,
        });
        const subAction = readDshMcpSubAction(params?.toolCall);
        const automationTool = (trustedDshAction === 'dsh_job' || trustedDshAction === 'dsh_schedule')
          ? MCP_TOOLS.find(({ name }) => name === trustedDshAction)
          : null;
        const delegatesAutomationWrite = Boolean(
          this.subagentBridge?.automation &&
          automationTool?.inputSchema?.properties?.action?.enum?.includes(subAction) &&
          !isReadOnlyDshMcpCall(trustedDshAction, params?.toolCall)
        );
        if (delegatesAutomationWrite && allowOnceOpt) {
          return { outcome: 'selected', optionId: allowOnceOpt.optionId };
        }
        if (isAutoApproveDshMcpCall(trustedDshAction, params?.toolCall) && allowOpt) {
          return { outcome: 'selected', optionId: allowOpt.optionId };
        }
      }

      // Honor DSH Full-Access auto-approve using `allow_once` (never `allow_always`, so
      // switching DSH back to Standard or Read-Only later immediately re-enables prompts).
      // Do NOT auto-approve unsandboxed ACP commands for `workspace-write + never`.
      if (isFullAccessPermission(livePerm) && isAutoApprovePermission(livePerm) && allowOpt) {
        if (active && bridgedPluginCall) {
          this._recordMcpToolCall({
            toolCallId: params?.toolCall?.toolCallId,
            acpSessionId,
            dshSessionId: active.dshSessionId,
            hostId: active.hostId || 'local',
            action: bridgedPluginCall.action,
            rawInput: bridgedPluginCall.rawInput,
          });
        }
        return { outcome: 'selected', optionId: allowOpt.optionId };
      }

      // In Standard mode, auto-approve strictly read-only inspection tools (read_file,
      // list_dir, grep_search, find_by_name, search_web, etc.) so reading never nags the user.
      if (isReadOnlyBtwToolCall(params?.toolCall) && allowOpt) {
        return { outcome: 'selected', optionId: allowOpt.optionId };
      }
    }

    if (!userQuestions || !asker || asker.session?.header?.origin === 'subagent' || isFailClosedNoPrompt(livePerm)) {
      if (asker?.session?.header?.origin === 'subagent' || isFailClosedNoPrompt(livePerm)) {
        this.logger?.info?.(
          `[dsh-agent-bridge] Fail-closed Antigravity permission (${toolName}) in unattended/no-prompt session ${active?.dshSessionId || acpSessionId}`
        );
      }
      return denyOpt ? { outcome: 'selected', optionId: denyOpt.optionId } : { outcome: 'cancelled' };
    }

    const offerAlways = Boolean(
      !livePerm.planActive && alwaysOpt && alwaysOpt.optionId !== allowOpt?.optionId
    );
    const compactDetail = formatCompactAcpApprovalDetail(params?.toolCall);
    const isCommandTool = /(command|shell|bash|terminal|exec)/i.test(String(toolName));
    const questionEn = isCommandTool
      ? `Allow running this command on ${hostLabel}?`
      : `Allow ${toolName} on ${hostLabel}?`;
    const questionZh = isCommandTool
      ? `允许在 ${hostLabel} 运行该命令？`
      : `允许在 ${hostLabel} 执行 ${toolName}？`;
    const originNoteEn = asker === agent ? '' : '\n(Requested from a /btw side thread)';
    const originNoteZh = asker === agent ? '' : '\n（来自 /btw 旁路快问）';
    const detailEn = (livePerm.planActive
      ? `${compactDetail.en}\n(Plan mode is active — use /plan off to exit)`
      : compactDetail.en) + originNoteEn;
    const detailZh = (livePerm.planActive
      ? `${compactDetail.zh}\n（当前处于计划模式，可发送 /plan off 退出）`
      : compactDetail.zh) + originNoteZh;

    const approvalItem = buildApprovalQuestionItem({
      id: 'acp-permission',
      header: `Antigravity (${hostLabel})`,
      questionEn,
      questionZh,
      detailEn,
      detailZh,
      subjectName: `${hostLabel} · ${toolName}`,
      allowAlways: offerAlways,
    });

    const res = await askBridgeApproval({
      userQuestions,
      agent: asker,
      signal: active?.signal,
      sessionId: asker.id,
      beforeAsk: asker === agent ? active?.closeOpenBlocks : undefined,
      question: approvalItem,
      logger: this.logger,
    });

    if (res.outcome === 'aborted' || res.outcome === 'error') {
      return { outcome: 'cancelled' };
    }
    if (res.outcome === 'always' && alwaysOpt) {
      if (active && (trustedDshAction || bridgedPluginCall)) {
        this._recordMcpToolCall({
          toolCallId: params?.toolCall?.toolCallId,
          acpSessionId,
          dshSessionId: active.dshSessionId,
          hostId: active.hostId || 'local',
          action: trustedDshAction || bridgedPluginCall.action,
          rawInput: trustedDshAction ? (params?.toolCall?.rawInput ?? params?.toolCall?.args) : bridgedPluginCall.rawInput,
        });
      }
      return { outcome: 'selected', optionId: alwaysOpt.optionId };
    }
    if (res.outcome === 'allow' && allowOpt) {
      if (active && (trustedDshAction || bridgedPluginCall)) {
        this._recordMcpToolCall({
          toolCallId: params?.toolCall?.toolCallId,
          acpSessionId,
          dshSessionId: active.dshSessionId,
          hostId: active.hostId || 'local',
          action: trustedDshAction || bridgedPluginCall.action,
          rawInput: trustedDshAction ? (params?.toolCall?.rawInput ?? params?.toolCall?.args) : bridgedPluginCall.rawInput,
        });
      }
      return { outcome: 'selected', optionId: allowOpt.optionId };
    }
    return denyOpt ? { outcome: 'selected', optionId: denyOpt.optionId } : { outcome: 'cancelled' };
  }

  /**
   * The session an approval or question card is shown in. A `/btw` side session has the permissions of the
   * conversation it was opened from and asks there: DSH only lets an ordinary session raise a card.
   */
  _cardSession(acpSessionId, agent) {
    return acpSessionId && this.btwSideSessions.has(acpSessionId)
      ? btwParentAgent(this, agent?.id, 'antigravity', agent)
      : agent;
  }

  async _handleUserInputRequest(hostLabel, _method, params) {
    const acpSessionId = params?.sessionId;
    const active = acpSessionId ? this.activeTurns.get(acpSessionId) : null;
    const agent = active?.dshSessionId ? this.ctx?.agents?.get?.(active.dshSessionId) : undefined;
    const asker = this._cardSession(acpSessionId, agent);
    const userQuestions = typeof this.ctx?.get === 'function' ? this.ctx.get('userQuestions') : this.ctx?.userQuestions;
    const rawQuestions = Array.isArray(params?.questions) ? params.questions : [];
    const dshQuestions = mapAcpQuestionsToDsh(rawQuestions);
    if (!agent || !userQuestions || !asker || asker.session?.header?.origin === 'subagent' || dshQuestions.length === 0) {
      return { answers: [] };
    }
    const res = await askBridgeUserInput({
      userQuestions,
      agent: asker,
      signal: active?.signal,
      sessionId: asker.id,
      beforeAsk: asker === agent ? active?.closeOpenBlocks : undefined,
      questions: dshQuestions,
      logger: this.logger,
    });
    if (!res.ok) {
      return { answers: [] };
    }
    return { answers: Array.isArray(res.answer?.answers) ? res.answer.answers : [] };
  }

  async exitPlanMode(agent) {
    const dshSessionId = String(agent?.id || agent?.session?.id || '');
    if (!dshSessionId) return { ok: false };
    const existing = this.store.getLink(dshSessionId, 'antigravity');
    if (!existing || existing.engine !== 'antigravity' || !existing.acpSessionId) {
      return { ok: true, changed: false };
    }
    const client = this.clients.get(existing.hostId);
    const livePerm = resolveAcpModeForAgent(this.ctx, agent);
    const targetMode = livePerm.mode === 'plan' ? 'accept-edits' : livePerm.mode;
    if (client?.isAlive?.()) {
      const fallbackModeId = targetMode === 'auto' ? 'accept-edits' : null;
      const modeRes = await client.setMode(existing.acpSessionId, targetMode, { fallbackModeId });
      this.readOnlyEnforcedSessions.delete(existing.acpSessionId);
      this.store.setLink(dshSessionId, {
        ...existing,
        mode: targetMode,
        ...(modeRes?.ok && modeRes.appliedMode ? { appliedMode: modeRes.appliedMode } : {}),
      });
      return { ok: true, changed: true, mode: modeRes?.appliedMode || targetMode };
    }
    this.store.setLink(dshSessionId, { ...existing, mode: targetMode });
    return { ok: true, changed: true, mode: targetMode };
  }

  _resolveRoute(dshSessionId, rawCwd) {
    return resolveDriverRoute(this, dshSessionId, rawCwd);
  }

  async _ensureAcpSession(route, dshSessionId, requestedModel, requestedEffort, desiredMode, agent = null, { allowRecreate = true, messages } = {}) {
    if (this.subagentBridge?.hasEnabledMcpTools?.()) {
      try { await this.subagentBridge.ensureListening(); } catch {}
    }
    const client = await this._getClient(route.host, route.cwd);

    const authDir = this.store.getAuthDirForHost(route.host, 'antigravity');
    const mcpServers = client.remoteMcpAvailable !== false && this.subagentBridge
      ? await this.subagentBridge.getAcpMcpServers({
          host: route.host,
          dshSessionId,
          agent,
          parentEngine: 'antigravity',
          authDir,
        })
      : [];

    const sel = this.resolveAcpModelSelection(requestedModel, requestedEffort);
    const desiredModelKey = sel.compositeModelId;

    const activeLink = this.store.getLink(dshSessionId);
    const existing = this.store.getLink(dshSessionId, 'antigravity');
    const switchedFromOtherEngine = Boolean(activeLink?.engine && activeLink.engine !== 'antigravity');
    const btwMeta = this.subagentBridge?.getBtwChildMeta?.(dshSessionId) || null;
    const isBtwNode = Boolean(btwMeta || existing?.role === 'btw' || activeLink?.role === 'btw');
    const reusable = existing?.engine === 'antigravity' && existing.hostId === route.hostId && existing.acpSessionId;
    const currentPrior = !isBtwNode && Array.isArray(messages) ? extractPriorUserTurnHashes(messages) : null;
    const rewound = reusable && isConversationRewound(existing.syncedUserTurns, currentPrior);
    if (rewound && this.activeTurns.has(existing.acpSessionId)) {
      throw new Error('Wait for the active Antigravity turn to finish before rewinding.');
    }
    let recoveringHistory = Boolean(rewound);

    if (reusable && !rewound) {
      const procKey = `${route.hostId}:${existing.acpSessionId}`;
      const wasLoadedInProc = this.loadedInProc.has(procKey);
      let restored = true;
      if (!wasLoadedInProc) {
        try {
          client.setUpdateListener(existing.acpSessionId, null);
          const loaded = await client.loadSession(existing.acpSessionId, existing.cwd || route.cwd, mcpServers);
          this._refreshCatalog(loaded?.models?.availableModels);
          this.loadedInProc.add(procKey);
        } catch (err) {
          if (!allowRecreate || !isAcpSessionNotFoundError(err)) {
            throw err;
          }
          this.logger?.warn?.(
            `[dsh-agent-bridge] session/load reported missing session ${existing.acpSessionId} on ${route.label}, recreating with preserved metadata: ${err?.message || err}`
          );
          restored = false;
          recoveringHistory = true;
        }
      }

      if (restored) {
        if (isBtwNode) {
          this.btwSideSessions.add(existing.acpSessionId);
        }
        const rec = { ...existing };
        let dirty = false;
        if (desiredModelKey && (!wasLoadedInProc || rec.model !== desiredModelKey)) {
          await client.setModel(rec.acpSessionId, sel.compositeModelId, sel.baseModel, sel.thoughtLevel);
          rec.model = desiredModelKey;
          rec.thoughtLevel = sel.thoughtLevel;
          dirty = true;
        }
        if (desiredMode && (!wasLoadedInProc || rec.mode !== desiredMode || !rec.appliedMode)) {
          const prevApplied = rec.appliedMode || rec.mode || '';
          const fallbackModeId = desiredMode === 'auto' ? 'accept-edits' : null;
          const modeRes = await client.setMode(rec.acpSessionId, desiredMode, { fallbackModeId });
          if (desiredMode === 'plan' && (!modeRes?.ok || modeRes.appliedMode !== 'plan')) {
            this.readOnlyEnforcedSessions.add(rec.acpSessionId);
          } else if (desiredMode !== 'plan') {
            this.readOnlyEnforcedSessions.delete(rec.acpSessionId);
          }
          // Fail-closed: if downgrading out of `auto` failed completely, ACP would remain
          // in `auto` and skip `session/request_permission` callbacks altogether.
          if (!modeRes?.ok && desiredMode !== 'auto' && prevApplied === 'auto') {
            throw new Error(`Failed to downgrade Antigravity session permission from auto to ${desiredMode}; blocked execution to prevent privilege escalation.`);
          }
          rec.mode = desiredMode;
          if (modeRes?.ok && modeRes.appliedMode) {
            rec.appliedMode = modeRes.appliedMode;
          }
          dirty = true;
        }
        if (dirty || switchedFromOtherEngine) this.store.setLink(dshSessionId, rec);
        return {
          client,
          acpSessionId: rec.acpSessionId,
          sel: desiredModelKey ? sel : this.resolveAcpModelSelection(rec.model, rec.thoughtLevel),
          isBtwNode,
          isFreshPromoted: false,
          needsTranscriptSeed: Boolean(switchedFromOtherEngine && !isBtwNode),
          seedReason: switchedFromOtherEngine ? 'seeded' : '',
          promoInfo: null,
        };
      }
    }

    const promoInfo = (!isBtwNode && !recoveringHistory)
      ? (this.subagentBridge?.consumePromotedSession?.(dshSessionId) || null)
      : null;
    const headerParent = (!isBtwNode && !recoveringHistory && agent?.session?.header?.origin !== 'subagent')
      ? (agent?.session?.header?.parentSession || '')
      : '';
    const isFreshPromoted = Boolean(!isBtwNode && !recoveringHistory && (promoInfo || headerParent || agent?.session?.header?.isSeeded));

    const created = await client.newSession(route.cwd, mcpServers);
    const acpSessionId = created.sessionId;
    this._refreshCatalog(created?.models?.availableModels);

    if (isBtwNode) {
      this.btwSideSessions.add(acpSessionId);
    }

    if (desiredModelKey) {
      await client.setModel(acpSessionId, sel.compositeModelId, sel.baseModel, sel.thoughtLevel);
    }
    let appliedMode = created?.modes?.currentModeId || 'default';
    if (desiredMode) {
      const fallbackModeId = desiredMode === 'auto' ? 'accept-edits' : null;
      const modeRes = await client.setMode(acpSessionId, desiredMode, { fallbackModeId });
      if (modeRes?.ok && modeRes.appliedMode) appliedMode = modeRes.appliedMode;
      if (desiredMode === 'plan' && (!modeRes?.ok || modeRes.appliedMode !== 'plan')) {
        this.readOnlyEnforcedSessions.add(acpSessionId);
      } else if (desiredMode !== 'plan') {
        this.readOnlyEnforcedSessions.delete(acpSessionId);
      }
      if (!modeRes?.ok && desiredMode !== 'auto' && created?.modes?.currentModeId === 'auto') {
        await client.closeSession(acpSessionId);
        throw new Error(`New Antigravity session defaulted to auto and could not be downgraded to ${desiredMode}; blocked execution.`);
      }
    }

    const preserveRouteOverride = Boolean(route.isOverride || existing?.routeOverride || activeLink?.routeOverride);
    const preservedMountId = route.mount?.id || existing?.mountId || activeLink?.mountId || null;
    const model = desiredModelKey || created?.models?.currentModelId || this.getDefaultSelection().model;
    const resolvedSel = desiredModelKey ? sel : this.resolveAcpModelSelection(model, requestedEffort);
    this.store.setLink(dshSessionId, {
      engine: 'antigravity',
      hostId: route.hostId,
      acpSessionId,
      cwd: route.cwd,
      ...(preserveRouteOverride ? { routeOverride: true, mountId: preservedMountId } : {}),
      model,
      thoughtLevel: resolvedSel.thoughtLevel,
      mode: desiredMode || appliedMode || 'accept-edits',
      appliedMode,
      ...(isBtwNode
        ? {
            role: 'btw',
            parentSessionId: btwMeta?.parentSessionId || existing?.parentSessionId || activeLink?.parentSessionId || '',
            btwLabel: btwMeta?.label || existing?.btwLabel || activeLink?.btwLabel || '[BTW]',
            btwQuestion: btwMeta?.question || existing?.btwQuestion || activeLink?.btwQuestion || '',
            seededParentContext: false,
            syncedParentMsgCount: 0,
          }
        : (isFreshPromoted
            ? { promotedFrom: promoInfo?.sourceSessionId || headerParent }
            : ((existing?.promotedFrom || activeLink?.promotedFrom)
                ? { promotedFrom: existing?.promotedFrom || activeLink?.promotedFrom }
                : {}))),
    });
    this.loadedInProc.add(`${route.hostId}:${acpSessionId}`);
    if (rewound) {
      const staleId = existing.acpSessionId;
      const key = `${route.hostId}:${staleId}`;
      this.logger?.info?.(`[dsh-agent-bridge] Replaced Antigravity session ${staleId} after conversation rewind`);
      client.setUpdateListener(staleId, null);
      this.sessionLastActiveAt.delete(key);
      this.readOnlyEnforcedSessions.delete(staleId);
      this.recentMcpToolCalls = this.recentMcpToolCalls.filter((call) => call.acpSessionId !== staleId);
      if (this.loadedInProc.delete(key)) {
        try { await client.closeSession?.(staleId); } catch {}
      }
    }
    return {
      client,
      acpSessionId,
      sel: resolvedSel,
      isBtwNode,
      isFreshPromoted,
      needsTranscriptSeed: !isBtwNode && (!rewound || currentPrior.count > 0),
      seedReason: recoveringHistory ? 'recovered' : (isFreshPromoted ? 'promoted' : 'seeded'),
      promoInfo,
    };
  }

  async *stream(options) {
    // Handle lightweight metadata purposes (e.g., auto session title generation) deterministically
    if (options.purpose) {
      const title = extractPurposeTitle(options.messages);
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: title };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: title } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }

    if (!this.isEnabled()) {
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            code: 'INVALID_REQUEST',
            message: 'Antigravity engine is disabled in Settings -> External Agents. Enable it before sending messages.',
          },
        },
      };
      return;
    }

    const dshSessionId = String(options.sessionId || `ephemeral-${Date.now()}`);
    const agent = options.sessionId ? this.ctx?.agents?.get?.(options.sessionId) : undefined;
    const rawCwd = agent?.session?.header?.cwd;
    const route = this._resolveRoute(dshSessionId, rawCwd);
    if (!route.ok) {
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            code: route.code || 'INVALID_DIRECTORY',
            message: route.reason,
          },
        },
      };
      return;
    }

    if (!this.authManager.isAuthorizedForRun(route.host, 'antigravity')) {
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            code: 'INVALID_REQUEST',
            message: `Host "${route.label}" is not signed in to Antigravity. Open Settings -> External Agents to sign in for this host.`,
          },
        },
      };
      return;
    }

    let preparedInput;
    try {
      preparedInput = await prepareMainChatAttachments({
        ctx: this.ctx,
        messages: options.messages,
        route,
        dshSessionId,
        authDir: this.store.getAuthDirForHost(route.host, 'antigravity'),
        signal: options.signal,
        logger: this.logger,
      });
    } catch (err) {
      if (options.signal?.aborted) {
        yield {
          type: 'finish',
          reason: { kind: 'aborted', failure: { code: 'ABORTED', message: err?.message || 'Aborted' } },
        };
        return;
      }
      preparedInput = { promptText: extractLatestUserPrompt(options.messages), images: [] };
    }

    const promptText = preparedInput.promptText;
    const preparedImages = Array.isArray(preparedInput.images) ? preparedInput.images : [];
    if (!promptText && preparedImages.length === 0) {
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: '(空消息)' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '(空消息)' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }

    const perm = resolveAcpModeForAgent(this.ctx, agent);
    const queue = new AsyncQueue();
    let client;
    let acpSessionId;
    let reasoningOpen = false;
    let reasoningText = '';
    let textOpen = false;
    let textContent = '';
    const fileLinks = createFileLinkStreamFilter({ rootCwd: route.cwd, isRemote: Boolean(route.isRemote) });
    let nextBlockIndex = 0;
    let reasoningIndex = -1;
    let textIndex = -1;
    const seenToolStates = new Map();
    const appendPluginRecord = await resolveAppendPluginRecord(this.ctx, this.logger);
    const toolTracker = createTurnToolTracker(agent?.session, {
      engine: 'antigravity',
      hostLabel: route.label,
      isRemote: Boolean(route.isRemote),
      appendPluginRecord,
      logger: this.logger,
    });

    const emitText = (delta) => {
      if (!delta) return;
      textContent += delta;
      queue.push({ type: 'text-delta', index: textIndex, text: delta });
    };

    const closeText = () => {
      if (!textOpen) return;
      emitText(fileLinks.flush());
      queue.push({ type: 'block-end', index: textIndex, block: { type: 'text', text: textContent } });
      textOpen = false;
    };

    const ensureReasoning = () => {
      if (!reasoningOpen) {
        closeText();
        reasoningIndex = nextBlockIndex++;
        reasoningOpen = true;
        reasoningText = '';
        queue.push({ type: 'block-start', index: reasoningIndex, blockType: 'reasoning' });
      }
    };

    const ensureText = () => {
      if (!textOpen) {
        if (reasoningOpen) {
          queue.push({ type: 'block-end', index: reasoningIndex, block: { type: 'reasoning', text: reasoningText } });
          reasoningOpen = false;
          reasoningText = '';
        }
        textIndex = nextBlockIndex++;
        textOpen = true;
        textContent = '';
        queue.push({ type: 'block-start', index: textIndex, blockType: 'text' });
      }
    };

    const closeOpenBlocks = () => {
      if (reasoningOpen) {
        queue.push({ type: 'block-end', index: reasoningIndex, block: { type: 'reasoning', text: reasoningText } });
        reasoningOpen = false;
      }
      closeText();
    };

    const runPromise = (async () => {
      const liveToolOutputs = new Map();
      let stderrCursor = 0;
      try {
        const ensured = await this._ensureAcpSession(
          route,
          dshSessionId,
          options.model,
          options.reasoningEffort,
          perm.mode,
          agent,
          { messages: options.messages }
        );
        client = ensured.client;
        acpSessionId = ensured.acpSessionId;
        stderrCursor = typeof client.getStderrCursor === 'function' ? client.getStderrCursor() : 0;
        const sel = ensured.sel;
        const reportContextWindow = createContextWindowReporter(
          agent?.session, await this.resolveModel(options.model || sel.baseModel), options.reasoningEffort,
        );
        this._touchActivity(route.hostId, acpSessionId);

        this.activeTurns.set(acpSessionId, {
          dshSessionId: options.sessionId,
          hostId: route.hostId,
          hostLabel: route.label,
          signal: options.signal,
          closeOpenBlocks,
        });

        const pendingAskQuestions = new Map(); // callId -> { callId, questions }
        const answeredAskCallIds = new Set();
        const latestUsageUpdate = {};

        client.setUpdateListener(acpSessionId, (update) => {
          const kind = update?.sessionUpdate;
          if (kind === 'usage_update') {
            const used = toNonNegInt(update.used);
            if (used > 0) latestUsageUpdate.used = used;
            reportContextWindow(update.size);
            this._recordLearnedContextWindow(sel.baseModel, update.size);
          } else if (kind === 'agent_thought_chunk') {
            const delta = update?.content?.text || '';
            if (delta) {
              ensureReasoning();
              reasoningText += delta;
              queue.push({ type: 'reasoning-delta', index: reasoningIndex, text: delta });
            }
          } else if (kind === 'agent_message_chunk') {
            const delta = update?.content?.text || '';
            if (delta) {
              ensureText();
              emitText(fileLinks.push(delta));
            }
          } else if (kind === 'available_commands_update' && Array.isArray(update?.availableCommands)) {
            this.availableCommands = update.availableCommands;
            try {
              this.onAvailableCommands?.(update.availableCommands);
            } catch {}
          } else if (kind === 'session_info_update' && update?.title && agent?.session && !ensured.isBtwNode && !this.subagentBridge?.isManagedChild?.(dshSessionId)) {
            try {
              const titleSvc = this.ctx?.get?.('sessionTitle');
              const rawTitle = typeof update.title === 'string' ? update.title.trim() : '';
              if (titleSvc?.rename && rawTitle) {
                titleSvc.rename(agent.session, rawTitle);
              }
            } catch {}
          } else if (kind === 'tool_call' || kind === 'tool_call_update') {
            const trustedAction = extractTrustedDshMcpAction(update);
            const bridgedPlugin = !trustedAction
              ? extractBridgedPluginMcpCall(update, this.subagentBridge?.getBridgedPluginToolNames?.())
              : null;
            const trackedMcpAction = trustedAction || bridgedPlugin?.action || '';
            if (trackedMcpAction) {
              const tStatus = normalizeToolStatus(update?.status, 'running');
              if (tStatus === 'completed' || tStatus === 'failed') {
                this._completeMcpToolCall({
                  toolCallId: update?.toolCallId,
                  acpSessionId,
                });
              } else {
                this._recordMcpToolCall({
                  toolCallId: update?.toolCallId,
                  acpSessionId,
                  dshSessionId: options.sessionId,
                  hostId: route.hostId,
                  action: trackedMcpAction,
                  rawInput: trustedAction ? (update?.rawInput ?? update?.args) : bridgedPlugin?.rawInput,
                });
              }
            }
            // Track pending `ask_question` calls so paused ACP turns automatically
            // surface DSH's native `ctx.userQuestions.ask` interactive popup.
            if (isAskQuestionToolName(update?.name)) {
              const qCallId = String(update?.toolCallId || 'ask_question');
              const qStatus = normalizeToolStatus(update?.status, 'running');
              if (qStatus === 'completed' || qStatus === 'failed') {
                pendingAskQuestions.delete(qCallId);
              } else if (!answeredAskCallIds.has(qCallId)) {
                const extracted = extractAcpAskQuestions(update);
                const prev = pendingAskQuestions.get(qCallId);
                pendingAskQuestions.set(qCallId, {
                  callId: qCallId,
                  questions: extracted.length > 0 ? extracted : (prev?.questions || []),
                });
              }
            }
            const toolPayload = buildAcpToolEvent(update, {
              engine: 'antigravity',
              hostLabel: route.label,
              sessionId: dshSessionId,
              isRemote: Boolean(route.isRemote),
            });
            const live = liveToolOutputs.get(toolPayload.callId);
            if (toolPayload.status === 'running' && toolPayload.output && toolTracker.canAppend) {
              const entry = live ?? { output: '', lastEmitMs: -Infinity, timer: null };
              // A cumulative snapshot already contains the prior output.
              const output = toolPayload.output;
              const isCumulative = entry.output && (
                output.includes(entry.output) ||
                (entry.output.length >= 1024 && output.includes(entry.output.slice(-512)))
              );
              entry.output = entry.output && !isCumulative
                ? retainToolOutputTail(entry.output + output)
                : output;
              toolPayload.output = entry.output;
              entry.payload = toolPayload;
              liveToolOutputs.set(toolPayload.callId, entry);
              scheduleToolOutput(entry, () => toolTracker.emit(entry.payload));
              return;
            }
            if (live && toolPayload.status !== 'running') {
              clearTimeout(live.timer);
              liveToolOutputs.delete(toolPayload.callId);
              toolPayload.output ||= live.output;
            }
            if (!toolTracker.emit(toolPayload)) {
              const formatted = formatPlainToolTrajectory(toolPayload);
              const callId = toolPayload.callId;
              if (seenToolStates.get(callId) !== formatted) {
                seenToolStates.set(callId, formatted);
                ensureReasoning();
                const chunk = `\n${formatted}\n`;
                reasoningText += chunk;
                queue.push({ type: 'reasoning-delta', index: reasoningIndex, text: chunk });
              }
            }
          }
        });

        let wirePromptText = promptText;
        if (ensured.isBtwNode) {
          const btwMeta = this.subagentBridge?.getBtwChildMeta?.(dshSessionId) || null;
          const link = this.store.getLink(dshSessionId, 'antigravity');
          const parentAgent = btwParentAgent(this, dshSessionId, 'antigravity', agent);

          if (!link?.seededParentContext) {
            const snap = parentAgent
              ? buildAgentTranscriptSnapshot(parentAgent, 14000, 0)
              : { text: btwMeta?.parentContextText || '', totalEntries: btwMeta?.syncedParentMsgCount || 0 };
            const ctxText = snap.text || btwMeta?.parentContextText || '';
            const rawBody = [
              '这是一条旁路快问（/btw）分支对话，用于临时答疑与查证，不会写入主对话历史。请结合当前工作区与下方主对话摘要，用清晰易读的 Markdown 直接回答用户的问题。',
              ctxText ? `\n<current_conversation_context>\n${ctxText}\n</current_conversation_context>` : '',
              `\n[旁路提问]\n${promptText}`,
            ].filter(Boolean).join('\n');
            wirePromptText = neutralizeSlashCommandsForBtw(rawBody, this.availableCommands);
            if (link) {
              this.store.setLink(dshSessionId, {
                ...link,
                seededParentContext: true,
                syncedParentMsgCount: snap.totalEntries || btwMeta?.syncedParentMsgCount || 0,
              });
            }
          } else {
            const prevCount = Number(link.syncedParentMsgCount || 0);
            const deltaSnap = parentAgent
              ? buildAgentTranscriptSnapshot(parentAgent, 8000, prevCount)
              : { text: '', totalEntries: prevCount };
            const rawBody = [
              deltaSnap.text ? `<main_conversation_new_turns>\n${deltaSnap.text}\n</main_conversation_new_turns>\n` : '',
              promptText,
            ].filter(Boolean).join('\n');
            wirePromptText = neutralizeSlashCommandsForBtw(rawBody, this.availableCommands);
            if (deltaSnap.totalEntries > prevCount) {
              this.store.setLink(dshSessionId, {
                ...link,
                syncedParentMsgCount: deltaSnap.totalEntries,
              });
            }
          }
        } else if (ensured.isFreshPromoted || ensured.needsTranscriptSeed) {
          const priorSeed = extractPriorMessagesTranscript(options.messages, 16000);
          const parentSnap = ensured.promoInfo?.sourceBtwMeta?.parentContextText || '';
          const parts = [];
          if (parentSnap) {
            parts.push(`<origin_parent_context>\n${parentSnap.slice(0, 8000)}\n</origin_parent_context>`);
          }
          if (priorSeed) {
            parts.push(`<inherited_conversation_history>\n${priorSeed}\n</inherited_conversation_history>`);
          }
          if (parts.length > 0) {
            if (ensured.seedReason === 'recovered') {
              parts.push('[说明：底层 Antigravity 会话已重建，请基于以上历史上下文继续回应用户最新消息。]');
            } else if (ensured.seedReason === 'seeded') {
              parts.push('[说明：请基于以上历史上下文继续回应用户最新消息。]');
            } else if (perm.mode === 'plan') {
              parts.push('[说明：请基于以上历史上下文，在当前只读/规划模式下继续回应用户最新消息。]');
            } else {
              parts.push('[说明：本会话已由旁路/分支对话转为独立主对话，现已恢复正常读写与命令权限，请基于以上完整上下文继续回应用户最新消息。]');
            }
            parts.push(promptText);
            wirePromptText = parts.join('\n\n');
          }
        }

        const MAX_ASK_ROUNDS = 6;
        let currentPromptText = wirePromptText;
        let stopReason = null;
        const aggUsage = {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          totalTokens: 0,
        };

        for (let askRound = 0; askRound <= MAX_ASK_ROUNDS; askRound++) {
          const promptBlocks = [{ type: 'text', text: currentPromptText }];
          if (askRound === 0 && preparedImages.length > 0) {
            for (const img of preparedImages) {
              if (img?.data) {
                promptBlocks.push({
                  type: 'image',
                  mimeType: String(img.mimeType || 'image/png'),
                  data: img.data,
                });
              }
            }
          }
          const res = await client.prompt(
            acpSessionId,
            promptBlocks,
            options.signal
          );
          stopReason = res?.stopReason;

          if (res?.usage) {
            const cachedRead = toNonNegInt(res.usage.cachedReadTokens);
            const cachedWrite = toNonNegInt(res.usage.cachedWriteTokens);
            const rawIn = toNonNegInt(res.usage.inputTokens);
            const out = toNonNegInt(res.usage.outputTokens);
            const total = toNonNegInt(res.usage.totalTokens);
            const thoughtTokens = toNonNegInt(res.usage.thoughtTokens);
            aggUsage.inputTokens += uncachedPromptTokens(rawIn, cachedRead, cachedWrite, out, total, thoughtTokens);
            aggUsage.outputTokens += out;
            aggUsage.cacheReadTokens += cachedRead;
            aggUsage.cacheWriteTokens += cachedWrite;
            aggUsage.reasoningTokens += thoughtTokens;
            aggUsage.totalTokens += total;
          }

          if (stopReason === 'cancelled' || options.signal?.aborted) break;

          // If `agy acp` paused the turn with an uncompleted `ask_question` tool_call,
          // bridge it seamlessly into DSH's native `ctx.userQuestions.ask` interactive card
          // and immediately feed the user's answer back in the next `session/prompt`.
          const pendingList = [...pendingAskQuestions.values()].filter(
            (entry) => entry && entry.questions.length > 0 && !answeredAskCallIds.has(entry.callId)
          );
          const pendingAsk = pendingList.length > 0 ? pendingList[pendingList.length - 1] : null;
          if (!pendingAsk || askRound >= MAX_ASK_ROUNDS) break;

          const dshQuestions = mapAcpQuestionsToDsh(pendingAsk.questions);
          if (dshQuestions.length === 0) break;

          answeredAskCallIds.add(pendingAsk.callId);
          pendingAskQuestions.delete(pendingAsk.callId);
          closeOpenBlocks();

          const userQuestions = typeof this.ctx?.get === 'function' ? this.ctx.get('userQuestions') : this.ctx?.userQuestions;
          const canUseNativeQuestionUi = Boolean(
            userQuestions &&
            agent &&
            agent.session?.header?.origin !== 'subagent' &&
            !ensured.isBtwNode
          );

          if (canUseNativeQuestionUi) {
            const askRes = await askBridgeUserInput({
              userQuestions,
              agent,
              signal: options.signal,
              sessionId: dshSessionId,
              beforeAsk: closeOpenBlocks,
              questions: dshQuestions,
              logger: this.logger,
            });
            if (askRes.aborted || options.signal?.aborted) {
              stopReason = 'cancelled';
              break;
            }
            if (askRes.ok) {
              currentPromptText = formatDshAnswersForAcp(dshQuestions, askRes.answer);
              continue;
            }
          }

          // Graceful fallback (e.g. inside subagents or headless environments without UI):
          // render the questions as readable Markdown so they are never hidden inside a collapsed tool row.
          const fallbackMd = formatQuestionsAsMarkdownFallback(dshQuestions);
          if (fallbackMd) {
            ensureText();
            const prefix = textContent.trim() ? '\n\n' : '';
            const block = prefix + fallbackMd;
            textContent += block;
            queue.push({ type: 'text-delta', index: textIndex, text: block });
          }
          break;
        }

        closeOpenBlocks();

        const finalUsage = normalizeAntigravityTurnUsage({ aggUsage, latestUsageUpdate });
        if (finalUsage) queue.push({ type: 'usage', usage: finalUsage });

        if (stopReason === 'cancelled' || options.signal?.aborted) {
          queue.push({
            type: 'finish',
            reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'ACP turn cancelled' } },
          });
        } else {
          const link = this.store.getLink(dshSessionId);
          if (!ensured.isBtwNode && link?.engine === 'antigravity' && link.acpSessionId === acpSessionId) {
            this.store.setLink(dshSessionId, { ...link, syncedUserTurns: extractCommittedUserTurnHashes(options.messages) });
          }
          queue.push({ type: 'finish', reason: { kind: 'stop' } });
        }
      } catch (err) {
        closeOpenBlocks();
        if (options.signal?.aborted) {
          queue.push({
            type: 'finish',
            reason: { kind: 'aborted', failure: { code: 'ABORTED', message: err?.message || 'Aborted' } },
          });
        } else {
          const turnStderr = typeof client?.getStderrSince === 'function' ? client.getStderrSince(stderrCursor) : '';
          const classified = classifyAntigravityError(err, turnStderr);
          if (classified?.kind === 'rate_limit') {
            try {
              this.onRateLimited?.(route.hostId);
            } catch {}
          }
          queue.push({
            type: 'finish',
            reason: {
              kind: 'error',
              failure: {
                code: classified?.code || 'TRANSPORT',
                message: `[Antigravity (${route.label})] ${classified?.message || err?.message || String(err)}`,
              },
            },
          });
        }
      } finally {
        for (const live of liveToolOutputs.values()) clearTimeout(live.timer);
        toolTracker.finalizeRunning(options.signal?.aborted ? 'Interrupted' : 'Turn ended unexpectedly', liveToolOutputs);
        liveToolOutputs.clear();
        if (acpSessionId) {
          this.activeTurns.delete(acpSessionId);
          client?.setUpdateListener(acpSessionId, null);
          this._touchActivity(route.hostId, acpSessionId);
        }
        flushPendingHostDispose(this, route.hostId);
        queue.close();
      }
    })();

    for await (const chunk of queue) {
      yield chunk;
    }
    await runPromise;
  }

  /**
   * Execute `/compact` natively against the active Antigravity ACP session.
   */
  async runCompact({ agent, instructions = '', signal } = {}) {
    if (!this.isEnabled()) {
      throw new Error('Antigravity engine is disabled in Settings.');
    }
    const dshSessionId = agent?.id || agent?.session?.id;
    if (!dshSessionId) {
      throw new Error('Unable to locate the current session.');
    }
    const existing = this.store.getLink(dshSessionId, 'antigravity');
    if (!existing || existing.engine !== 'antigravity' || !existing.acpSessionId) {
      return { text: 'No Antigravity conversation history to compact yet.' };
    }
    if (this.activeTurns.has(existing.acpSessionId)) {
      throw new Error('A turn is currently running; wait for it to finish before running /compact.');
    }

    const rawCwd = agent?.session?.header?.cwd;
    const route = this._resolveRoute(dshSessionId, rawCwd);
    if (!route.ok) throw new Error(route.reason);
    if (!this.authManager.isAuthorizedForRun(route.host, 'antigravity')) {
      throw new Error(`Host "${route.label}" is not signed in to Antigravity.`);
    }

    const curModel = agent?.model?.current?.();
    const perm = resolveAcpModeForAgent(this.ctx, agent);
    const { client, acpSessionId, sel } = await this._ensureAcpSession(
      route,
      dshSessionId,
      curModel?.model || existing.model,
      curModel?.reasoningEffort || existing.thoughtLevel,
      perm.mode,
      agent,
      { allowRecreate: false }
    );
    this._touchActivity(route.hostId, acpSessionId);
    this.activeTurns.set(acpSessionId, {
      dshSessionId,
      hostId: route.hostId,
      hostLabel: route.label,
      signal,
    });

    let afterUsed = null;
    let contextSize = null;
    let replyText = '';

    client.setUpdateListener(acpSessionId, (update) => {
      if (update?.sessionUpdate === 'usage_update') {
        const used = toNonNegInt(update.used);
        if (used > 0) afterUsed = used;
        const size = toNonNegInt(update.size);
        if (size > 0) {
          contextSize = size;
          this._recordLearnedContextWindow(sel.baseModel, contextSize);
        }
      } else if (update?.sessionUpdate === 'agent_message_chunk' && update?.content?.text) {
        replyText += update.content.text;
      } else if (update?.sessionUpdate === 'available_commands_update' && Array.isArray(update.availableCommands)) {
        this.availableCommands = update.availableCommands;
        try { this.onAvailableCommands?.(update.availableCommands); } catch {}
      }
    });

    const compactLine = instructions ? `/compact ${instructions}` : '/compact';
    try {
      const res = await client.prompt(acpSessionId, [{ type: 'text', text: compactLine }], signal);
      const usageTotal = toNonNegInt(res?.usage?.totalTokens);
      const formatTok = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n));
      const detailParts = [];
      if (afterUsed && contextSize) {
        detailParts.push(`context usage ${formatTok(afterUsed)} / ${formatTok(contextSize)} tokens`);
      } else if (usageTotal > 0) {
        detailParts.push(`summary used ${formatTok(usageTotal)} tokens`);
      }
      const header = `Compacted Antigravity (${route.label}) context${detailParts.length ? ` (${detailParts.join(', ')})` : ''}.`;
      const trimmedReply = replyText.trim();
      return { text: trimmedReply ? `${header}\n\n${trimmedReply}` : header };
    } finally {
      this.activeTurns.delete(acpSessionId);
      client.setUpdateListener(acpSessionId, null);
      this._touchActivity(route.hostId, acpSessionId);
      flushPendingHostDispose(this, route.hostId);
    }
  }

  hasActiveTurnsForHost(hostId = null) {
    return hasActiveTurnsForHost(this.activeTurns, hostId);
  }

  async disposeHost(hostId, { deferIfBusy = false } = {}) {
    return disposeDriverHost(this, hostId, {
      deferIfBusy,
      sessionLastActiveAt: this.sessionLastActiveAt,
      onEvictSession: (sid) => {
        this.btwSideSessions.delete(sid);
        this.readOnlyEnforcedSessions.delete(sid);
      },
      onAfterClear: () => {
        this.recentMcpToolCalls = this.recentMcpToolCalls.filter((r) => r.hostId !== hostId);
      },
    });
  }

  async disposeAll({ deferIfBusy = false } = {}) {
    return disposeAllDriverHosts(this, {
      deferIfBusy,
      onClearAll: () => {
        this.sessionLastActiveAt.clear();
        this.btwSideSessions.clear();
        this.readOnlyEnforcedSessions.clear();
        this.recentMcpToolCalls = [];
      },
    });
  }
}
