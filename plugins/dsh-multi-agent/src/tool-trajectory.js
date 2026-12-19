import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import filePaths from './client/modules/file-paths.cjs';

const { normalizeDisplayPath } = filePaths;
export const MAX_DIFF_FILES = 8;
export const MAX_DIFF_FIELD_CHARS = 12000;
export const MAX_DIFF_TOTAL_CHARS = 40000;
const MAX_HUNK_EDITS = 200;

/**
 * Shared structured tool-trajectory normalizer for external Agent engines
 * (Antigravity ACP & Codex app-server).
 *
 * Emits durable non-surface DSH plugin records (`plugin:agent-bridge/tool`,
 * marked `ignorable: true` via `@deepseek-ai/dsh-session`'s `appendPluginRecord`)
 * so `dsh-client-ui-conversation` + `conversation.chat.node` render native
 * monochrome single-line collapsible tool rows (matching DSH's own UI) while
 * remaining 100% compatible with DSH v4 fail-closed persistence replay.
 */

export const EXTERNAL_TOOL_EVENT_TYPE = 'plugin:agent-bridge/tool';

let cachedAppendPluginRecord = null;
let negativeResolvedWithCtx = false;
let pendingResolvePromise = null;
let warnedMissingPluginRecordApi = false;

/**
 * Resolve DSH's live host `appendPluginRecord` export.
 * DSH 0.3+ exports `appendPluginRecord` from `@deepseek-ai/dsh-session-store`
 * (DSH 0.2.x exported it from `@deepseek-ai/dsh-session`). Must resolve the exact
 * singleton loaded by the running DSH host because `appendPluginRecord` accesses
 * module-private Session commit state.
 */
const SESSION_STORE_PACKAGES = ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session'];

export async function resolveAppendPluginRecord(ctx = null, logger = null) {
  if (typeof cachedAppendPluginRecord === 'function') {
    return cachedAppendPluginRecord;
  }
  if (negativeResolvedWithCtx) {
    return null;
  }
  if (pendingResolvePromise) {
    return pendingResolvePromise;
  }

  pendingResolvePromise = (async () => {
    // 1. Primary path: host runtime interception routes peerDependencies to the live singleton
    for (const pkgName of SESSION_STORE_PACKAGES) {
      try {
        const mod = await import(pkgName);
        if (typeof mod?.appendPluginRecord === 'function') {
          cachedAppendPluginRecord = mod.appendPluginRecord;
          return cachedAppendPluginRecord;
        }
      } catch {}
    }

    // 2. Fallback via Cordis pluginPackages runtime resolution table
    let pluginPackages = null;
    let entries = null;
    let anchorUrl;
    try {
      pluginPackages = ctx?.get?.('pluginPackages') || null;
      entries = pluginPackages?.resolution?.entries || null;
      const installAnchor = ctx?.get?.('profileContext')?.installAnchor;
      if (typeof installAnchor === 'string' && installAnchor.trim()) {
        anchorUrl = pathToFileURL(installAnchor).href;
      }
    } catch {}
    for (const pkgName of SESSION_STORE_PACKAGES) {
      try {
        const entry = Array.isArray(entries)
          ? entries.find((item) => item?.name === pkgName && typeof item?.packageDir === 'string')
          : null;
        const pkgDir = entry?.packageDir
          || pluginPackages?.packageOf?.(pkgName, anchorUrl)?.dir;
        if (pkgDir) {
          let entryFile = 'lib/index.js';
          try {
            const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
            if (typeof manifest?.main === 'string' && manifest.main.trim()) {
              entryFile = manifest.main.trim();
            }
          } catch {}
          const targetUrl = pathToFileURL(path.resolve(pkgDir, entryFile)).href;
          const mod = await import(targetUrl);
          if (typeof mod?.appendPluginRecord === 'function') {
            cachedAppendPluginRecord = mod.appendPluginRecord;
            return cachedAppendPluginRecord;
          }
        }
      } catch {}
    }

    // 3. Fallback via Cordis Loader internal ESM importer anchored at the DSH install
    let internal = null;
    try {
      internal = ctx?.get?.('loader')?.internal || null;
    } catch {}
    if (anchorUrl && typeof internal?.import === 'function') {
      for (const pkgName of SESSION_STORE_PACKAGES) {
        try {
          const mod = await internal.import(pkgName, anchorUrl, {});
          if (typeof mod?.appendPluginRecord === 'function') {
            cachedAppendPluginRecord = mod.appendPluginRecord;
            return cachedAppendPluginRecord;
          }
        } catch {}
      }
    }

    if (pluginPackages || anchorUrl) {
      negativeResolvedWithCtx = true;
    }
    if (!warnedMissingPluginRecordApi) {
      warnedMissingPluginRecordApi = true;
      logger?.warn?.(
        '[dsh-agent-bridge] @deepseek-ai/dsh-session-store appendPluginRecord unavailable; falling back to plain tool trajectory to avoid writing non-ignorable session events'
      );
    }
    return null;
  })().finally(() => {
    pendingResolvePromise = null;
  });

  return pendingResolvePromise;
}

export function getCachedAppendPluginRecord() {
  return cachedAppendPluginRecord;
}

export function primeAppendPluginRecord(ctx = null, logger = null) {
  void resolveAppendPluginRecord(ctx, logger);
}

function truncateInline(text, maxLen = 160) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function truncateBlock(text, maxLen = 3600) {
  const s = String(text ?? '').trim();
  if (!s) return '';
  return s.length > maxLen ? `${s.slice(0, maxLen)}\n… (已截断)` : s;
}

function stringifyBounded(val, maxLen = 2000) {
  if (val === undefined || val === null) return '';
  if (typeof val === 'string') return truncateBlock(val, maxLen);
  try {
    return truncateBlock(JSON.stringify(val, null, 2), maxLen);
  } catch {
    return truncateBlock(String(val), maxLen);
  }
}

export function classifyExternalTool(rawName = '', rawKind = '') {
  const name = String(rawName || '').trim().toLowerCase();
  const kind = String(rawKind || '').trim().toLowerCase();

  if (/(?:^|[_/-])dsh_schedule$/.test(name)) {
    return { category: 'tool', label: '定时任务' };
  }

  if (/(?:^|[_/-])dsh_job$/.test(name)) {
    return { category: 'command', label: '后台监控' };
  }

  if (
    name === 'collabagenttoolcall' ||
    name === 'invoke_subagent' ||
    name === 'subagent' ||
    /(?:^|[_/-])dsh_(list_targets|spawn_subagent|wait_subagent|send_subagent_message|list_subagents)$/.test(name)
  ) {
    return { category: 'subagent', label: '子代理' };
  }

  if (
    name === 'run_command' ||
    name === 'commandexecution' ||
    name === 'command' ||
    name === 'bash' ||
    name === 'pwsh' ||
    name === 'shell' ||
    name === 'terminal' ||
    kind === 'execute' ||
    kind === 'command' ||
    kind === 'terminal'
  ) {
    return { category: 'command', label: '运行命令' };
  }

  if (
    name === 'read_file' ||
    name === 'view_file' ||
    name === 'view_file_outline' ||
    name === 'view_code_item' ||
    name === 'imageview' ||
    name === 'image_view' ||
    name === 'read' ||
    kind === 'read'
  ) {
    return { category: 'read', label: name.includes('image') ? '读取图片' : '读取' };
  }

  if (
    name === 'edit_file' ||
    name === 'edit' ||
    name === 'replace_file_content' ||
    name === 'multi_replace_file_content' ||
    name === 'filechange' ||
    name === 'file_change' ||
    name === 'apply_patch' ||
    kind === 'edit'
  ) {
    return { category: 'edit', label: '编辑' };
  }

  if (name === 'write_to_file' || name === 'write_file' || name === 'write' || kind === 'write') {
    return { category: 'write', label: '写入' };
  }

  if (name === 'grep_search' || name === 'grep' || name === 'ripgrep' || name === 'codebase_search') {
    return { category: 'search', label: '搜索文件内容' };
  }

  if (name === 'find_by_name' || name === 'list_dir' || name === 'glob' || name === 'ls' || kind === 'search') {
    return { category: 'glob', label: '查找文件' };
  }

  if (name === 'search_web' || name === 'websearch' || name === 'web_search') {
    return { category: 'web', label: '网页搜索' };
  }

  if (name === 'read_url_content' || name === 'web_fetch' || name === 'webfetch' || kind === 'fetch') {
    return { category: 'web', label: '网页获取' };
  }

  if (name === 'ask_question' || name === 'ask_user_question' || name === 'request_user_input') {
    return { category: 'tool', label: '向用户提问' };
  }

  if (name.startsWith('mcp_') || name.startsWith('mcp/') || name === 'mcptoolcall') {
    return { category: 'mcp', label: 'MCP 工具' };
  }

  return { category: 'tool', label: '工具调用' };
}

function cleanTargetForDisplay(name, target) {
  let t = String(target || '').trim();
  if (!t) return '';
  // Clean verbose ACP MCP default titles like "Run mcp_dsh-subagents_dsh_list_targets"
  t = t.replace(/^Run\s+mcp_dsh-subagents_/i, '');
  t = t.replace(/^mcp_dsh-subagents_/i, '');
  t = t.replace(/^Run\s+mcp_/i, '');
  if (/^dsh_list_targets$/i.test(t)) return '查询可用目标';
  if (/^dsh_list_subagents$/i.test(t)) return '查询运行中子代理';
  if (/^dsh_spawn_subagent$/i.test(t)) return '启动子代理';
  if (/^dsh_wait_subagent$/i.test(t)) return '等待子代理完成';
  if (/^dsh_send_subagent_message$/i.test(t)) return '向子代理发消息';
  if (/^dsh_schedule$/i.test(t)) return '管理定时任务';
  if (/^dsh_job$/i.test(t)) return '管理后台任务';
  return truncateInline(t, 160);
}

function formatDshAutomationTarget(rawName, input) {
  const name = String(rawName || '').trim().toLowerCase();
  let obj = input;
  if (typeof obj === 'string') {
    try { obj = JSON.parse(obj); } catch { obj = null; }
  }
  if (!obj || typeof obj !== 'object') return '';
  const act = String(obj.action || '').trim().toLowerCase();
  if (/(?:^|[_/-])dsh_schedule$/.test(name)) {
    const verbs = {
      create: '创建定时任务',
      list: '查询定时任务',
      update: '更新定时任务',
      pause: '暂停定时任务',
      resume: '恢复定时任务',
      delete: '删除定时任务',
      run_now: '立即触发定时任务',
    };
    const verb = verbs[act] || '管理定时任务';
    const detail = obj.title || obj.id || '';
    return detail ? truncateInline(`${verb} · ${detail}`, 160) : verb;
  }
  if (/(?:^|[_/-])dsh_job$/.test(name)) {
    const verbs = {
      start: '启动后台监控',
      list: '查询后台任务',
      output: '读取后台输出',
      kill: '停止后台任务',
    };
    const verb = verbs[act] || '管理后台任务';
    const detail = obj.label || obj.command || obj.job_id || '';
    return detail ? truncateInline(`${verb} · ${detail}`, 160) : verb;
  }
  return '';
}

function extractAcpToolTarget(update) {
  const autoTarget = formatDshAutomationTarget(update?.name, update?.rawInput ?? update?.args);
  if (autoTarget) return autoTarget;

  if (Array.isArray(update?.locations) && update.locations.length > 0) {
    const first = update.locations[0];
    if (typeof first?.path === 'string' && first.path.trim()) {
      const lineSuffix = typeof first.line === 'number' ? `:${first.line}` : '';
      return truncateInline(`${first.path.trim()}${lineSuffix}`, 160);
    }
  }

  const input = update?.rawInput ?? update?.args;
  if (input && typeof input === 'object') {
    if (Array.isArray(input.questions) && input.questions.length > 0) {
      const firstQ = input.questions.find((q) => typeof q?.question === 'string' && q.question.trim())?.question;
      if (firstQ) {
        const suffix = input.questions.length > 1 ? ` (+${input.questions.length - 1})` : '';
        return truncateInline(`${firstQ.trim()}${suffix}`, 160);
      }
    }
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
      'prompt',
      'task',
      'target',
    ];
    for (const k of targetKeys) {
      if (typeof input[k] === 'string' && input[k].trim()) {
        return truncateInline(input[k], 160);
      }
    }
  }

  if (typeof update?.title === 'string' && update.title.trim()) {
    return truncateInline(update.title, 160);
  }
  return '';
}

function extractAcpToolInput(update) {
  const input = update?.rawInput ?? update?.args;
  if (!input) return '';
  if (typeof input === 'object') {
    const cmd = input.command || input.CommandLine || input.cmd;
    if (typeof cmd === 'string' && cmd.trim()) {
      const cwd = input.cwd || input.Cwd;
      return truncateBlock(cwd ? `$ ${cmd.trim()}\n(cwd: ${cwd})` : cmd.trim(), 2000);
    }
  }
  return stringifyBounded(input, 2000);
}

const MAX_TOOL_OUTPUT_BYTES = 64 * 1024;
const TOOL_OUTPUT_INTERVAL_MS = 200;

export function retainToolOutputTail(output) {
  if (output.length <= MAX_TOOL_OUTPUT_BYTES && Buffer.byteLength(output) <= MAX_TOOL_OUTPUT_BYTES) {
    return output;
  }
  // Bound the conversion even when a single notification contains a very large string.
  let start = Math.max(0, output.length - MAX_TOOL_OUTPUT_BYTES);
  const first = output.charCodeAt(start);
  if (start > 0 && first >= 0xdc00 && first <= 0xdfff) start++;
  const bytes = Buffer.from(output.slice(start));
  start = Math.max(0, bytes.length - MAX_TOOL_OUTPUT_BYTES);
  while ((bytes[start] & 0xc0) === 0x80) start++;
  return bytes.toString('utf8', start);
}

export function scheduleToolOutput(entry, emit) {
  if (entry.timer) return;
  const flush = () => {
    entry.timer = null;
    entry.lastEmitMs = performance.now();
    emit();
  };
  const delay = TOOL_OUTPUT_INTERVAL_MS - (performance.now() - entry.lastEmitMs);
  if (delay <= 0) {
    flush();
  } else {
    entry.timer = setTimeout(flush, Math.ceil(delay));
    entry.timer.unref?.();
  }
}

function extractAcpToolOutput(update, hasDiffs, running) {
  const errRaw = update?.error;
  let error = '';
  if (errRaw && !running) {
    error = truncateBlock(
      typeof errRaw === 'string' ? errRaw : (errRaw.message || JSON.stringify(errRaw)),
      1500
    );
  }

  const parts = [];
  if (Array.isArray(update?.content)) {
    for (const item of update.content) {
      if (!item) continue;
      if (item.type === 'text' && item.text) parts.push(item.text);
      else if (item.type === 'content' && item.content?.type === 'text' && item.content.text) {
        parts.push(item.content.text);
      } else if (item.type === 'diff' && item.path && !hasDiffs) {
        parts.push(`diff ${item.path}`);
      }
    }
  }

  let output = '';
  if (parts.length > 0) {
    output = parts.join('\n');
  } else if (typeof update?.rawOutput === 'string') {
    output = update.rawOutput;
  } else if (update?.rawOutput && typeof update.rawOutput === 'object') {
    if (!running && !error && typeof update.rawOutput.error === 'string' && update.rawOutput.error.trim()) {
      error = truncateBlock(update.rawOutput.error, 1500);
    }
    const candidate = update.rawOutput.stdout || update.rawOutput.stderr || update.rawOutput.message;
    if (typeof candidate === 'string') output = candidate;
  }

  if (running) return { output: retainToolOutputTail(output), error: '', exitCode: null };
  output = truncateBlock(output, 3600);
  let exitCode = typeof update?.rawOutput?.exitCode === 'number'
    ? update.rawOutput.exitCode
    : (typeof update?.exitCode === 'number' ? update.exitCode : null);

  if (exitCode === null) {
    const exitMatch = `${output}\n${error}`.match(/\bCommand exited with code (-?\d+)\b/i);
    if (exitMatch) {
      const parsedCode = Number(exitMatch[1]);
      if (Number.isFinite(parsedCode)) exitCode = parsedCode;
    }
  }

  return { output, error, exitCode };
}

export function normalizeToolStatus(rawStatus, fallback = 'running') {
  const s = String(rawStatus || fallback).trim().toLowerCase();
  if (s === 'completed' || s === 'success' || s === 'done' || s === 'succeeded') return 'completed';
  if (s === 'failed' || s === 'error' || s === 'declined' || s === 'cancelled' || s === 'canceled') return 'failed';
  return 'running';
}

// Myers' bidirectional search finds a point on the shortest edit path using
// two frontiers. Each recursive half needs only its own frontier.
function bisectLines(oldLines, newLines, a, b, x, y) {
  const n = b - a;
  const m = y - x;
  const limit = Math.ceil((n + m) / 2);
  const offset = limit + 1;
  const delta = n - m;
  const odd = delta % 2 !== 0;
  const forward = new Int32Array(2 * offset + 1).fill(-1);
  const backward = forward.slice();
  forward[offset + 1] = backward[offset + 1] = 0;
  for (let distance = 0; distance <= limit; distance++) {
    for (const reverse of [false, true]) {
      const frontier = reverse ? backward : forward;
      const opposite = reverse ? forward : backward;
      for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
        const index = offset + diagonal;
        let i = diagonal === -distance || (diagonal !== distance && frontier[index - 1] < frontier[index + 1])
          ? frontier[index + 1]
          : frontier[index - 1] + 1;
        let j = i - diagonal;
        while (i < n && j < m && (reverse ? oldLines[b - i - 1] === newLines[y - j - 1]
          : oldLines[a + i] === newLines[x + j])) {
          i++;
          j++;
        }
        frontier[index] = i;
        const other = opposite[offset + delta - diagonal];
        if (reverse !== odd && other >= 0 && i + other >= n && i <= n && j <= m) {
          return reverse ? [b - i, y - j] : [a + i, x + j];
        }
      }
    }
  }
  return null;
}

function* textHunks(oldText, newText) {
  const lines = (text) => (text ?? '').replace(/\r\n/g, '\n').match(/[^\n]*\n|[^\n]+$/g) || [];
  const oldLines = lines(oldText);
  const newLines = lines(newText);
  const edits = [];
  function collect(a, b, x, y) {
    while (a < b && x < y && oldLines[a] === newLines[x]) {
      edits.push([' ', oldLines[a++]]);
      x++;
    }
    let suffix = 0;
    while (a < b && x < y && oldLines[b - 1] === newLines[y - 1]) {
      b--;
      y--;
      suffix++;
    }
    let split = null;
    if (a < b && x < y) {
      // Bulk replacements with no shared lines have a trivial shortest path.
      const prior = new Set(oldLines.slice(a, b));
      for (let j = x; j < y; j++) {
        if (prior.has(newLines[j])) {
          split = bisectLines(oldLines, newLines, a, b, x, y);
          break;
        }
      }
    }
    if (split && !(split[0] === a && split[1] === x) && !(split[0] === b && split[1] === y)) {
      collect(a, split[0], x, split[1]);
      collect(split[0], b, split[1], y);
    } else {
      for (let i = a; i < b; i++) edits.push(['-', oldLines[i]]);
      for (let j = x; j < y; j++) edits.push(['+', newLines[j]]);
    }
    for (let i = b; i < b + suffix; i++) edits.push([' ', oldLines[i]]);
  }
  collect(0, oldLines.length, 0, newLines.length);

  let oldStart = 1;
  let newStart = 1;
  for (let i = 0; i < edits.length;) {
    const start = i;
    while (edits[i]?.[0] === ' ') i++;
    const unchanged = i - start;
    if (i === edits.length) break;
    const skip = Math.max(0, unchanged - 3);
    oldStart += skip;
    newStart += skip;
    const hunkStart = start + skip;
    let context = 0;
    while (i < edits.length && context <= 6) {
      context = edits[i++][0] === ' ' ? context + 1 : 0;
    }
    i -= Math.max(0, context - 3);
    const body = [];
    const offsets = [oldStart, newStart];
    for (let j = hunkStart; j < i; j++) {
      const [prefix, line] = edits[j];
      if (prefix !== '+') oldStart++;
      if (prefix !== '-') newStart++;
      const terminated = line.endsWith('\n');
      body.push(prefix + (terminated ? line.slice(0, -1) : line));
      if (!terminated) body.push('\\ No newline at end of file');
    }
    yield { offsets, body };
  }
}

function* patchHunks(patch) {
  let hunk;
  let remaining = null;
  for (const line of patch.split(/\r?\n/)) {
    const header = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (header) {
      if (hunk) yield hunk;
      remaining = [Number(header[2] ?? 1), Number(header[4] ?? 1)];
      hunk = {
        offsets: [Number(header[1]) + Number(remaining[0] === 0), Number(header[3]) + Number(remaining[1] === 0)],
        body: [],
      };
    } else if (hunk && line.startsWith('\\ ')) {
      hunk.body.push(line);
    } else if (/^[ +\-]/.test(line) && (remaining?.some((n) => n > 0)
      || (!remaining && !/^(---|\+\+\+) /.test(line)))) {
      hunk ??= { offsets: [1, 1], body: [] };
      hunk.body.push(line);
      if (remaining) {
        if (line[0] !== '+') remaining[0]--;
        if (line[0] !== '-') remaining[1]--;
      }
    }
  }
  if (hunk) yield hunk;
}

function boundDiff(hunks, budget) {
  let added = 0;
  let removed = 0;
  let unifiedDiff = '';
  let truncated = false;
  for (const { offsets, body } of hunks) {
    let [oldStart, newStart] = offsets;
    let oldCount = 0;
    let newCount = 0;
    let edits = 0;
    let visible = '';
    const save = () => {
      if (!edits || !visible) return;
      const oldLine = oldCount ? oldStart : oldStart - 1;
      const newLine = newCount ? newStart : newStart - 1;
      const header = '@@ -' + oldLine + ',' + oldCount + ' +' + newLine + ',' + newCount + ' @@\n';
      if (unifiedDiff.length + header.length + visible.length <= budget) unifiedDiff += header + visible;
      else truncated = true;
    };
    for (const line of body) {
      const plus = line[0] === '+';
      const minus = line[0] === '-';
      const marker = line[0] === '\\';
      if (edits === MAX_HUNK_EDITS && (plus || minus)) {
        save();
        oldStart += oldCount;
        newStart += newCount;
        oldCount = newCount = edits = 0;
        visible = '';
      }
      added += Number(plus);
      removed += Number(minus);
      if (truncated || unifiedDiff.length + visible.length + line.length + 1 > budget - 80) {
        // Persist only complete lines and keep totals over the entire hunk.
        save();
        visible = '';
        truncated = true;
      } else {
        visible += line + '\n';
      }
      if (!marker) {
        oldCount += Number(!plus);
        newCount += Number(!minus);
        edits += Number(plus || minus);
      }
    }
    save();
  }
  return { added, removed, unifiedDiff, truncated };
}

const firstText = (...values) => values.find((value) => typeof value === 'string');

function buildDiffs(changes, isRemote) {
  const diffs = [];
  let used = 0;
  for (const change of changes) {
    const path = normalizeDisplayPath(change?.path || change?.filePath, isRemote);
    if (typeof path !== 'string' || !path) continue;
    const oldPath = normalizeDisplayPath(change.oldPath, isRemote);
    const patch = firstText(change.unifiedDiff, change.diff, change.patch);
    const { oldText, newText } = change;
    if (diffs.length === MAX_DIFF_FILES) {
      diffs.at(-1).truncated = true;
      break;
    }
    const budget = Math.min(MAX_DIFF_FIELD_CHARS, MAX_DIFF_TOTAL_CHARS - used);
    const result = boundDiff(patch ? patchHunks(patch) : textHunks(firstText(oldText), firstText(newText)), budget);
    used += result.unifiedDiff.length;
    diffs.push({ path, ...(oldPath ? { oldPath } : {}), ...result });
  }
  return diffs;
}

function extractAcpDiffs(update, category, isRemote) {
  const structured = Array.isArray(update?.content)
    ? update.content.filter((item) => item?.type === 'diff')
    : [];
  if (structured.length) return buildDiffs(structured, isRemote);
  const input = update?.rawInput ?? update?.args ?? {};
  const path = firstText(input.AbsolutePath, input.TargetFile, input.file_path, input.filePath, input.path, update?.locations?.[0]?.path);
  if (category === 'write') {
    const newText = firstText(input.CodeContent, input.Content, input.content);
    return newText === undefined ? [] : buildDiffs([{ path, newText }], isRemote);
  }
  if (category === 'edit') {
    const replacements = Array.isArray(input.ReplacementChunks) ? input.ReplacementChunks : [input];
    const changes = replacements.filter(Boolean).map((chunk) => ({
      path,
      oldText: firstText(chunk.TargetContent, chunk.old_str, chunk.old_string),
      newText: firstText(chunk.ReplacementContent, chunk.new_str, chunk.new_string),
    })).filter(({ oldText, newText }) => oldText !== undefined || newText !== undefined);
    return buildDiffs(changes, isRemote);
  }
  return [];
}

export function buildAcpToolEvent(update, meta = {}) {
  const rawName = String(update?.name || update?.kind || 'tool').trim();
  const rawKind = String(update?.kind || '').trim();
  const { category, label } = classifyExternalTool(rawName, rawKind);
  let status = normalizeToolStatus(update?.status, 'running');
  const delta = update?.sessionUpdate === 'tool_call_update' && update?.toolCallId;
  const hasIdentity = !delta || update.name || update.kind;
  const diffs = extractAcpDiffs(update, category, meta.isRemote);
  const rawTarget = extractAcpToolTarget(update) || diffs[0]?.path || '';
  const target = normalizeDisplayPath(cleanTargetForDisplay(rawName, rawTarget
    || (!delta && (category === 'mcp' || category === 'tool') ? rawName : '')), meta.isRemote);
  const callId = String(update?.toolCallId || `${rawName}:${rawTarget || label}`);
  const input = extractAcpToolInput(update);
  const { output, error, exitCode } = extractAcpToolOutput(update, diffs.length > 0, status === 'running');
  if (status === 'completed' && typeof exitCode === 'number' && exitCode !== 0) {
    status = 'failed';
  }

  return {
    callId,
    engine: meta.engine || 'antigravity',
    hostLabel: meta.hostLabel || '',
    isRemote: Boolean(meta.isRemote),
    sessionId: meta.sessionId || '',
    ...(!delta || update.name ? { name: rawName } : {}),
    ...(hasIdentity ? { category, label } : {}),
    target,
    status,
    exitCode,
    input,
    output,
    error,
    ...(diffs.length ? { diffs } : {}),
  };
}

export function buildCodexToolEvent(item, phase = 'started', meta = {}) {
  if (!item || typeof item !== 'object') return null;
  const t = item.type;
  const status = normalizeToolStatus(item.status, phase === 'completed' ? 'completed' : 'running');
  const callId = String(item.id || `${t}:${Date.now()}`);
  const common = {
    callId,
    engine: 'codex',
    hostLabel: meta.hostLabel || '',
    isRemote: Boolean(meta.isRemote),
    sessionId: meta.sessionId || '',
  };

  if (t === 'commandExecution') {
    const cmd = normalizeDisplayPath(truncateInline(item.command || '', 160), meta.isRemote);
    const exitCode = typeof item.exitCode === 'number' ? item.exitCode : null;
    const rawOut = item.aggregatedOutput || item.stdout || item.output || '';
    const rawErr = item.stderr || item.error?.message || '';
    const trimmedOut = String(rawOut || '').trim();
    const trimmedErr = String(rawErr || '').trim();
    // Avoid cloning aggregated stdout into the red `error` block when stderr/error isn't distinct.
    const errText = status === 'failed' && trimmedErr && trimmedErr !== trimmedOut
      ? truncateBlock(trimmedErr, 1500)
      : '';
    const finalStatus = status === 'completed' && typeof exitCode === 'number' && exitCode !== 0
      ? 'failed'
      : status;
    return {
      ...common,
      name: 'command',
      category: 'command',
      label: '运行命令',
      target: cmd,
      status: finalStatus,
      exitCode,
      input: truncateBlock(item.command || '', 2000),
      output: truncateBlock(rawOut, 3600),
      error: errText,
    };
  }

  if (t === 'fileChange') {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    const paths = changes.map((c) => normalizeDisplayPath(c?.path || c?.filePath, meta.isRemote)).filter(Boolean);
    const diffs = buildDiffs(changes, meta.isRemote);
    const preview = paths.slice(0, 3).join(', ') + (paths.length > 3 ? ` +${paths.length - 3}` : '');
    return {
      ...common,
      name: 'file_change',
      category: 'edit',
      label: '编辑',
      target: truncateInline(preview, 160),
      status,
      exitCode: null,
      input: truncateBlock(paths.join('\n'), 2000),
      output: '',
      error: status === 'failed' ? truncateBlock(item.error?.message || '', 1500) : '',
      ...(diffs.length ? { diffs } : {}),
    };
  }

  if (t === 'mcpToolCall') {
    const rawName = [item.server, item.tool].filter(Boolean).join('/') || 'mcp';
    const { category, label } = classifyExternalTool(item.tool || rawName, 'mcp');
    const target = normalizeDisplayPath(
      formatDshAutomationTarget(item.tool || rawName, item.arguments) ||
      cleanTargetForDisplay(item.tool || rawName, item.tool || rawName), meta.isRemote);
    return {
      ...common,
      name: rawName,
      category,
      label,
      target,
      status,
      exitCode: null,
      input: stringifyBounded(item.arguments, 2000),
      output: stringifyBounded(item.result, 3600),
      error: item.error?.message ? truncateBlock(item.error.message, 1500) : '',
    };
  }

  if (t === 'webSearch') {
    return {
      ...common,
      name: 'web_search',
      category: 'web',
      label: '网页搜索',
      target: normalizeDisplayPath(truncateInline(item.query || '', 160), meta.isRemote),
      status,
      exitCode: null,
      input: truncateBlock(item.query || '', 1000),
      output: '',
      error: '',
    };
  }

  if (t === 'imageView') {
    return {
      ...common,
      name: 'image_view',
      category: 'read',
      label: '读取图片',
      target: normalizeDisplayPath(truncateInline(item.path || '', 160), meta.isRemote),
      status,
      exitCode: null,
      input: truncateBlock(item.path || '', 1000),
      output: '',
      error: '',
    };
  }

  if (t === 'collabAgentToolCall') {
    const tool = item.tool || 'subagent';
    return {
      ...common,
      name: tool,
      category: 'subagent',
      label: '子代理',
      target: normalizeDisplayPath(cleanTargetForDisplay(tool, tool), meta.isRemote),
      status,
      exitCode: null,
      input: '',
      output: '',
      error: '',
    };
  }

  if (t === 'dynamicToolCall') {
    const tool = item.tool || 'tool';
    const { category, label } = classifyExternalTool(tool);
    return {
      ...common,
      name: tool,
      category,
      label,
      target: normalizeDisplayPath(cleanTargetForDisplay(tool, tool), meta.isRemote),
      status,
      exitCode: null,
      input: '',
      output: '',
      error: '',
    };
  }

  return null;
}

/**
 * Clean, emoji-free fallback string representation (for `/btw` sidebar drawer
 * or ephemeral calls without a DSH `session.append` handle).
 */
export function formatPlainToolTrajectory(payload) {
  if (!payload) return '';
  const head = payload.label || payload.name || '工具调用';
  const targetPart = payload.target ? ` · ${payload.target}` : '';
  const exitPart = typeof payload.exitCode === 'number' && payload.exitCode !== 0 ? ` (exit ${payload.exitCode})` : '';
  const statusPart = payload.status === 'failed'
    ? ' [失败]'
    : (payload.status === 'running' ? ' …' : '');
  let line = `${head}${targetPart}${exitPart}${statusPart}`;
  if (payload.status === 'failed' && payload.error) {
    line += `\n  > error: ${truncateInline(payload.error, 200)}`;
  } else if (payload.status === 'completed' && payload.output) {
    line += `\n  > output: ${truncateInline(payload.output, 200)}`;
  }
  return line;
}

/**
 * Deduplicating per-turn emitter that writes durable ignorable plugin records
 * (`plugin:agent-bridge/tool`) into DSH's session log via `appendPluginRecord`
 * so each tool call renders as ONE single native-style row that updates in-place
 * from `running` -> `completed` / `failed`, while staying safely ignorable on
 * DSH v4 disk replay.
 *
 * Fail-safe: never falls back to raw `session.append()` on a DSH session,
 * because raw `session.append()` omits `ignorable: true` and would cause DSH v4
 * persistence readers to reject the session log after restart.
 */
export function createTurnToolTracker(session, meta = {}) {
  const appendRecordFn =
    typeof meta.appendPluginRecord === 'function'
      ? meta.appendPluginRecord
      : (typeof session?.appendPluginRecord === 'function'
          ? (sess, type, data) => sess.appendPluginRecord(type, data)
          : cachedAppendPluginRecord);
  const canAppend = Boolean(session && typeof appendRecordFn === 'function');
  const logger = meta.logger ?? null;
  const tracked = new Map(); // callId -> { started, sig, terminal }

  return {
    canAppend,
    emit(rawPayload) {
      if (!canAppend || !rawPayload?.callId) return false;
      const callId = String(rawPayload.callId);
      const prev = tracked.get(callId);
      // Never regress a completed/failed tool call back to running
      if (prev?.terminal && rawPayload.status === 'running') {
        return true;
      }

      const payload = {
        ...rawPayload,
        engine: rawPayload.engine || meta.engine || 'external',
        hostLabel: rawPayload.hostLabel || meta.hostLabel || '',
        isRemote: rawPayload.isRemote ?? Boolean(meta.isRemote),
        output: rawPayload.output || prev?.lastPayload.output || '',
      };

      const sig = JSON.stringify([
        payload.status,
        payload.target,
        payload.exitCode,
        payload.input ? payload.input.length : 0,
        payload.error || '',
        payload.name,
        payload.category,
        payload.diffs,
      ]);
      if (prev && prev.sig === sig && prev.lastPayload.output === payload.output) {
        return true;
      }

      const phase = !prev ? 'start' : (payload.status === 'running' ? 'update' : 'end');
      const terminal = payload.status === 'completed' || payload.status === 'failed';
      tracked.set(callId, { started: true, sig, terminal, lastPayload: payload });

      try {
        appendRecordFn(session, EXTERNAL_TOOL_EVENT_TYPE, {
          ...payload,
          phase,
        });
        return true;
      } catch (err) {
        logger?.warn?.(`[dsh-agent-bridge] appendPluginRecord failed: ${err?.message || err}`);
        return false;
      }
    },
    finalizeRunning(errorText = 'Interrupted', liveOutputs) {
      if (!canAppend) return 0;
      let count = 0;
      for (const [callId, entry] of tracked.entries()) {
        if (entry.terminal || !entry.lastPayload) continue;
        const payload = {
          ...entry.lastPayload,
          status: 'failed',
          output: liveOutputs?.get(callId)?.output || entry.lastPayload.output,
          error: entry.lastPayload.error || errorText,
        };
        tracked.set(callId, { ...entry, terminal: true, lastPayload: payload });
        try {
          appendRecordFn(session, EXTERNAL_TOOL_EVENT_TYPE, {
            ...payload,
            phase: 'end',
          });
          count += 1;
        } catch (err) {
          logger?.warn?.(`[dsh-agent-bridge] finalizeRunning appendPluginRecord failed: ${err?.message || err}`);
        }
      }
      return count;
    },
  };
}
