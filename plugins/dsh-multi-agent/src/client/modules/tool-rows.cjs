'use strict';

const React = require('react');
const { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } = React;
const { jsx, jsxs } = require('react/jsx-runtime');
const { createSnapshotStore, defineStore } = require('@deepseek-ai/dsh-client-store');
const {
  Button,
  DiffBlock,
  DisclosureRow,
  FileTypeIcon,
  HoverCard,
  IconApiOutlineRegular,
  IconBrowseOutlineRegular,
  IconChecklistOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
  IconClockOutlineRegular,
  IconCodeOutlineRegular,
  IconCompareSplitOutlineRegular,
  IconCordisPluginOutlineRegular,
  IconEditOutlineRegular,
  IconFolderCloseRegular,
  IconGlobeOutlineRegular,
  IconInspectOutlineRegular,
  IconNowrapFillRegular,
  IconQuestionOutlineRegular,
  IconSearchOutlineRegular,
  IconSparkleRegular,
  IconUsersOutlineRegular,
  IconWrapFillRegular,
  Menu,
  PathLabel,
  ReadBlock,
  SearchBlock,
  Tag,
  TerminalBlock,
  TextShimmer,
  Tooltip,
  WebBlock,
  languageForPath,
  useCodeHighlighter,
} = require('@deepseek-ai/dsh-client-ui-primitives');
const { basenameOfPath } = require('./api.cjs');
const { useBridgeI18n, isBuiltinDefaultToolLabel, translateLegacyToolTarget } = require('./i18n.cjs');
const { normalizeDisplayPath } = require('./file-paths.cjs');
const {
  buildDiffLabels,
  buildReadLabels,
  buildTerminalLabels,
  localFileAddress,
  openLocalOrRemoteFile,
  relativizeToCwd,
  remoteFileAddress,
} = require('./file-preview.cjs');

const EXT_TOOL_EVENT_TYPE = 'plugin:agent-bridge/tool';
const EXT_TOOL_NODE_KIND = 'ext-tool-call';

const CHANGES_REVIEW_TAB_ID = 'dsh-multi-agent:changes-review';
const CHANGES_REVIEW_TAB_KIND = 'agent-bridge-changes-review';
const CHANGES_REVIEW_PREFIX = 'dsh-resource://agent-bridge-changes/session/';

const COLLAPSED_ROWS = 4;
const MAX_RENDERED_LINES = 5000;
const GROUPED_NUM = new Intl.NumberFormat('en-US');

function mergeExternalToolState(prev, event) {
  const d = event?.data && typeof event.data === 'object' ? event.data : {};
  const nextStatus = d.status || prev?.status || 'running';
  const terminalPrev = prev && (prev.status === 'completed' || prev.status === 'failed');
  const status = terminalPrev && nextStatus === 'running' ? prev.status : nextStatus;
  return {
    callId: String(d.callId || prev?.callId || ''),
    seq: prev?.seq ?? event?.seq ?? 0,
    engine: d.engine || prev?.engine || 'external',
    hostLabel: d.hostLabel || prev?.hostLabel || '',
    sessionId: d.sessionId || prev?.sessionId || '',
    isRemote: d.isRemote !== undefined ? Boolean(d.isRemote) : Boolean(prev?.isRemote),
    name: d.name || prev?.name || 'tool',
    category: d.category || prev?.category || 'tool',
    label: d.label || prev?.label || '',
    target: d.target || prev?.target || '',
    status,
    exitCode: typeof d.exitCode === 'number' ? d.exitCode : (prev?.exitCode ?? null),
    input: d.input || prev?.input || '',
    output: d.output || prev?.output || '',
    error: d.error || prev?.error || '',
    diffs: d.diffs ?? prev?.diffs ?? [],
  };
}

const TOOL_CATEGORIES = new Set(['command', 'read', 'edit', 'write', 'search', 'glob', 'web', 'mcp', 'subagent', 'spawn', 'message', 'wait']);
const MCP_ACTIONS = {
  dsh_spawn_subagent: 'spawn',
  dsh_wait_subagent: 'wait',
  dsh_send_subagent_message: 'message',
  dsh_list_targets: 'targets',
  dsh_list_subagents: 'children',
  dsh_schedule: 'schedule',
  dsh_job: 'job',
};
const NATIVE_ACTION_CATEGORIES = new Set(Object.values(MCP_ACTIONS));
const FILE_LINK_CATEGORIES = new Set(['read', 'edit', 'write']);
const TOOL_NAMES = {
  command: /^(run_command|commandexecution|command|bash|pwsh|shell|terminal)$/,
  read: /^(read|read_file|view_file|view_file_outline|view_code_item)$/,
  edit: /^(edit|edit_file|replace_file_content|multi_replace_file_content|file_?change|apply_patch)$/,
  write: /^(write|write_file|write_to_file)$/,
  search: /^(search|grep|grep_search|ripgrep|codebase_search)$/,
  glob: /^(find_by_name|list_dir|glob|ls)$/,
  web: /^(search_web|web_?search|read_url_content|web_?fetch)$/,
  subagent: /^(collabagenttoolcall|invoke_subagent|subagent)$/,
  mcp: /^(mcp[_/].+|mcptoolcall|[a-z0-9_-]+\/[a-z0-9_.-]+)$/,
};

function resolveToolCategory(data) {
  const name = String(data.name || '').toLowerCase().trim();
  const mcp = name.match(/(?:^|[_/.-])(dsh_[a-z_]+)$/)?.[1];
  if (mcp && Object.hasOwn(MCP_ACTIONS, mcp)) return MCP_ACTIONS[mcp];
  if (/^(ask_question|ask_user_question|request_user_input)$/.test(name)) return 'ask';
  if (/^image_?view$/.test(name)) return 'image';
  if (TOOL_CATEGORIES.has(data.category)) return data.category;
  return Object.entries(TOOL_NAMES).find(([, pattern]) => pattern.test(name))?.[0];
}

function renderToolCategoryIcon(category) {
  switch (category) {
    case 'command': return jsx(IconApiOutlineRegular, {});
    case 'read':
    case 'image': return jsx(IconBrowseOutlineRegular, {});
    case 'edit':
    case 'write': return jsx(IconEditOutlineRegular, {});
    case 'search': return jsx(IconSearchOutlineRegular, {});
    case 'glob': return jsx(IconFolderCloseRegular, {});
    case 'web': return jsx(IconGlobeOutlineRegular, {});
    case 'subagent':
    case 'spawn':
    case 'wait':
    case 'message':
    case 'children': return jsx(IconUsersOutlineRegular, {});
    case 'mcp':
    case 'targets': return jsx(IconCordisPluginOutlineRegular, {});
    case 'schedule':
    case 'job': return jsx(IconClockOutlineRegular, {});
    case 'ask': return jsx(IconQuestionOutlineRegular, {});
    case 'todo': return jsx(IconChecklistOutlineRegular, {});
    default: return jsx(IconSparkleRegular, {});
  }
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/m;

function diffOpeningLine(diff) {
  const match = diff?.unifiedDiff?.match(HUNK_RE);
  return Number(match?.[3]) || null;
}

function splitContentLines(text) {
  if (!text) return [];
  return String(text).replace(/\r?\n$/, '').split(/\r?\n/);
}

function parseUnifiedDiffToHunks(diff) {
  const { unifiedDiff, oldText, newText } = diff || {};
  if (unifiedDiff) {
    const hunks = [];
    let current = null;
    let remaining = null;
    const flush = () => {
      if (current && current.lines.length > 0) hunks.push(current);
      current = null;
      remaining = null;
    };
    for (const line of String(unifiedDiff).split(/\r?\n/)) {
      const header = line.match(HUNK_RE);
      if (header) {
        flush();
        const oldStart = Number(header[1]);
        const oldLines = header[2] !== undefined ? Number(header[2]) : 1;
        const newStart = Number(header[3]);
        const newLines = header[4] !== undefined ? Number(header[4]) : 1;
        current = { oldStart, oldLines, newStart, newLines, lines: [] };
        remaining = [oldLines, newLines];
      } else if (current && remaining && (remaining[0] > 0 || remaining[1] > 0)) {
        const prefix = line[0];
        if (prefix === ' ' || prefix === '-' || prefix === '+') {
          current.lines.push(line);
          if (prefix === ' ' || prefix === '-') remaining[0] = Math.max(0, remaining[0] - 1);
          if (prefix === ' ' || prefix === '+') remaining[1] = Math.max(0, remaining[1] - 1);
        }
      }
    }
    flush();
    return hunks;
  }
  if (typeof oldText === 'string' || typeof newText === 'string') {
    const removed = oldText ? splitContentLines(oldText) : [];
    const added = newText ? splitContentLines(newText) : [];
    if (!removed.length && !added.length) return [];
    return [{
      oldStart: removed.length ? 1 : 0,
      oldLines: removed.length,
      newStart: added.length ? 1 : 0,
      newLines: added.length,
      lines: [
        ...removed.map((line) => '-' + line),
        ...added.map((line) => '+' + line),
      ],
    }];
  }
  return [];
}

function unifiedDiffToDiffBlocks(diff) {
  const { path, unifiedDiff, oldText, newText } = diff;
  if (!unifiedDiff) {
    return typeof newText === 'string' || typeof oldText === 'string'
      ? [{ path, oldText: oldText ?? null, newText: newText ?? '' }]
      : [];
  }
  const blocks = [];
  let remaining = null;
  let oldLines = [];
  let newLines = [];
  const join = (lines) => (lines.length ? lines.join('\n') + '\n' : '');
  const save = () => {
    if (oldLines.length || newLines.length) {
      blocks.push({ path, oldText: join(oldLines), newText: join(newLines) });
    }
    oldLines = [];
    newLines = [];
  };
  for (const line of unifiedDiff.split(/\r?\n/)) {
    const header = line.match(HUNK_RE);
    if (header) {
      save();
      remaining = [Number(header[2] ?? 1), Number(header[4] ?? 1)];
    } else if (remaining && (remaining[0] > 0 || remaining[1] > 0)) {
      if (line[0] === ' ' || line[0] === '-') { oldLines.push(line.slice(1)); remaining[0]--; }
      if (line[0] === ' ' || line[0] === '+') { newLines.push(line.slice(1)); remaining[1]--; }
    }
  }
  save();
  return blocks;
}

function countDiffs(diffs) {
  return diffs.reduce(
    (sum, diff) => ({
      added: sum.added + (diff.added || 0),
      removed: sum.removed + (diff.removed || 0),
    }),
    { added: 0, removed: 0 }
  );
}

function normalizedDiffs(data) {
  return (data.diffs || []).map((diff) => ({
    ...diff,
    path: normalizeDisplayPath(diff.path, data.isRemote),
    oldPath: normalizeDisplayPath(diff.oldPath, data.isRemote),
  }));
}

function selectTurnFileNodes(nodes) {
  return nodes.filter(
    (node) => node?.kind === EXT_TOOL_NODE_KIND
      && node.data?.status === 'completed'
      && !(typeof node.data?.exitCode === 'number' && node.data.exitCode !== 0)
      && node.data?.diffs?.length
  );
}

function groupChangedFiles(nodes, sessionId, cwd) {
  const files = new Map();
  for (const node of nodes) {
    if (node?.kind !== EXT_TOOL_NODE_KIND) continue;
    const data = node.data;
    for (const diff of normalizedDiffs(data)) {
      const lineStart = diffOpeningLine(diff);
      const hunks = parseUnifiedDiffToHunks(diff);
      const added = diff.added || 0;
      const deleted = diff.removed || 0;
      const existing = files.get(diff.path);
      if (existing) {
        existing.diffs.push(diff);
        existing.hunks.push(...hunks);
        existing.added += added;
        existing.deleted += deleted;
        existing.lineStart ||= lineStart;
        if (diff.truncated) existing.truncated = true;
      } else {
        const display = relativizeToCwd(diff.path, cwd) || diff.path;
        files.set(diff.path, {
          path: diff.path,
          display,
          basename: basenameOfPath(diff.path) || diff.path,
          lineStart,
          sessionId: sessionId || data.sessionId || '',
          isRemote: Boolean(data.isRemote),
          added,
          deleted,
          truncated: Boolean(diff.truncated),
          hunks,
          diffs: [diff],
        });
      }
    }
  }
  return [...files.values()].map((file) => {
    const firstDiff = file.diffs[0];
    const hasOld = file.hunks.some((h) => h.oldLines > 0) || (firstDiff && firstDiff.oldText !== null && firstDiff.oldText !== undefined && firstDiff.oldText !== '');
    const hasNew = file.hunks.some((h) => h.newLines > 0) || (firstDiff && firstDiff.newText !== '');
    return {
      ...file,
      before: file.hunks.length > 0 ? hasOld : true,
      after: file.hunks.length > 0 ? hasNew : true,
    };
  });
}

function changesReviewAddress({ sessionId, turn }) {
  return CHANGES_REVIEW_PREFIX + encodeURIComponent(String(sessionId || '')) + '/' + String(turn);
}

function parseChangesReviewAddress(address) {
  if (typeof address !== 'string' || !address.startsWith(CHANGES_REVIEW_PREFIX)) return undefined;
  const parts = address.slice(CHANGES_REVIEW_PREFIX.length).split('/');
  if (parts.length !== 2) return undefined;
  const [rawSessionId, rawTurn] = parts;
  if (!rawSessionId || !/^[1-9]\d*$/.test(rawTurn)) return undefined;
  try {
    return { sessionId: decodeURIComponent(rawSessionId), turn: Number(rawTurn) };
  } catch {
    return undefined;
  }
}

function changesReviewTabDefinition(t) {
  return {
    id: CHANGES_REVIEW_TAB_ID,
    kind: CHANGES_REVIEW_TAB_KIND,
    patterns: ['dsh-resource://agent-bridge-changes/**'],
    priority: 'extension',
    canOpen: (address) => parseChangesReviewAddress(address) !== undefined,
    title: (address) => {
      const parsed = parseChangesReviewAddress(address);
      return parsed ? t('review.title', { turn: String(parsed.turn) }) : address;
    },
  };
}

function createReviewStore() {
  return defineStore({
    init: () => ({ byTab: {} }),
    actions: {
      navigated: (draft, tabId, revision, index) => {
        const tab = draft.byTab[tabId];
        if (tab === undefined) {
          draft.byTab[tabId] = { index, split: true, wrap: false, navigated: revision };
        } else {
          tab.index = index;
          tab.navigated = revision;
        }
      },
      selected: (draft, tabId, index) => {
        if (draft.byTab[tabId]) draft.byTab[tabId].index = index;
      },
      toggledSplit: (draft, tabId) => {
        if (draft.byTab[tabId]) draft.byTab[tabId].split = !draft.byTab[tabId].split;
      },
      toggledWrap: (draft, tabId) => {
        if (draft.byTab[tabId]) draft.byTab[tabId].wrap = !draft.byTab[tabId].wrap;
      },
      forget: (draft, tabId) => {
        const next = {};
        for (const [id, value] of Object.entries(draft.byTab)) {
          if (id !== tabId) next[id] = value;
        }
        draft.byTab = next;
      },
    },
  });
}

function turnChangesKey(sessionId, turn) {
  return String(sessionId || '') + '\0' + String(turn);
}

function summarySignature(summary) {
  if (!summary) return '';
  return [
    summary.cwd || '',
    summary.isRemote ? '1' : '0',
    ...summary.files.map((file) => [
      file.path, file.display, file.added, file.deleted, file.hunks.length, file.truncated ? '1' : '0',
    ].join(':')),
  ].join('|');
}

function createTurnChangesRegistry() {
  const state = createSnapshotStore({});
  const signatures = new Map();
  const nodesByTurn = new Map();

  function commit(sessionId, turn, summary) {
    if (!sessionId || !Number.isSafeInteger(turn) || turn < 1) return;
    const key = turnChangesKey(sessionId, turn);
    const sig = summarySignature(summary);
    if (signatures.get(key) === sig) return;
    signatures.set(key, sig);
    state.update((draft) => {
      if (summary && summary.files.length > 0) draft[key] = summary;
      else delete draft[key];
    });
  }

  return {
    state,
    recordTurn(sessionId, turn, files, { cwd, isRemote } = {}) {
      if (!sessionId || !Number.isSafeInteger(turn) || turn < 1) return;
      const totals = files.reduce(
        (sum, file) => ({ added: sum.added + file.added, deleted: sum.deleted + file.deleted }),
        { added: 0, deleted: 0 }
      );
      commit(sessionId, turn, files.length > 0 ? {
        sessionId,
        turn,
        cwd: cwd || '',
        isRemote: Boolean(isRemote),
        files,
        total: files.length,
        added: totals.added,
        deleted: totals.deleted,
      } : null);
    },
    recordNode(node) {
      const data = node?.data;
      const turn = node?.location?.turn;
      const sessionId = data?.sessionId;
      if (!sessionId || !Number.isSafeInteger(turn) || turn < 1) return;
      if (!selectTurnFileNodes([node]).length) return;
      const key = turnChangesKey(sessionId, turn);
      let bucket = nodesByTurn.get(key);
      if (!bucket) {
        bucket = new Map();
        nodesByTurn.set(key, bucket);
      }
      bucket.set(data.callId || String(node.anchorSeq), node);
      const existing = state.getSnapshot()[key];
      const files = groupChangedFiles([...bucket.values()], sessionId, existing?.cwd);
      this.recordTurn(sessionId, turn, files, {
        cwd: existing?.cwd,
        isRemote: Boolean(data.isRemote || existing?.isRemote),
      });
    },
    reset() {
      signatures.clear();
      nodesByTurn.clear();
      state.set({});
    },
  };
}

// =========================================================================
// Shared FileDiff (1:1 parity with @deepseek-ai/dsh-client-ui-deliverables)
// =========================================================================

function hunkRows(hunk) {
  let oldNo = hunk.oldStart;
  let newNo = hunk.newStart;
  return hunk.lines.map((line) => {
    const text = line.slice(1);
    if (line[0] === '+') return { kind: 'add', old: undefined, new: newNo++, text };
    if (line[0] === '-') return { kind: 'del', old: oldNo++, new: undefined, text };
    return { kind: 'context', old: oldNo++, new: newNo++, text };
  });
}

function splitRows(hunk) {
  const rows = [];
  let dels = [];
  let adds = [];
  const flush = () => {
    for (let at = 0; at < Math.max(dels.length, adds.length); at += 1) {
      const left = dels[at];
      const right = adds[at];
      rows.push({ ...(left !== undefined ? { left } : {}), ...(right !== undefined ? { right } : {}) });
    }
    dels = [];
    adds = [];
  };
  for (const row of hunkRows(hunk)) {
    if (row.kind === 'del') dels.push({ no: row.old, text: row.text, kind: 'del' });
    else if (row.kind === 'add') adds.push({ no: row.new, text: row.text, kind: 'add' });
    else {
      flush();
      rows.push({
        left: { no: row.old, text: row.text, kind: 'context' },
        right: { no: row.new, text: row.text, kind: 'context' },
      });
    }
  }
  flush();
  return rows;
}

function renderedHunks(hunks) {
  let budget = MAX_RENDERED_LINES;
  const kept = [];
  for (const hunk of hunks) {
    if (budget === 0) return { hunks: kept, truncated: true };
    kept.push(hunk.lines.length <= budget ? hunk : { ...hunk, lines: hunk.lines.slice(0, budget) });
    budget -= Math.min(budget, hunk.lines.length);
  }
  return { hunks: kept, truncated: hunks.some((hunk, at) => kept[at] !== hunk) };
}

function highlightedSide(rows, side, highlighter) {
  const source = [];
  for (const row of rows) {
    const no = row[side];
    if (no !== undefined) source.push({ no, text: row.text });
  }
  if (!source.length) return new Map();
  const highlighted = highlighter(source.map((line) => line.text).join('\n'));
  if (!highlighted) return undefined;
  return new Map(source.map((line, index) => [line.no, highlighted[index] ?? []]));
}

function hunkHighlights(hunk, highlighter) {
  const rows = hunkRows(hunk);
  return {
    old: highlightedSide(rows, 'old', highlighter),
    new: highlightedSide(rows, 'new', highlighter),
  };
}

function hunkHeaderText(hunk) {
  return '@@ -' + hunk.oldStart + ',' + hunk.oldLines + ' +' + hunk.newStart + ',' + hunk.newLines + ' @@';
}

function splitRowKind(row) {
  return row.left?.kind === 'del' ? 'del' : (row.right?.kind === 'add' ? 'add' : 'context');
}

function DiffText({ text, spans }) {
  return jsx('span', {
    className: 'dab-diff-text',
    'data-diff-code': spans === undefined ? undefined : '',
    children: spans === undefined
      ? text
      : spans.map((span, index) => jsx('span', { style: span.style, children: span.text }, index)),
  });
}

function SplitColumns({ hunks, highlights }) {
  const paired = useMemo(
    () => hunks.map((hunk) => ({ header: hunkHeaderText(hunk), rows: splitRows(hunk) })),
    [hunks]
  );
  const columns = useRef({ left: null, right: null });
  const offsets = useRef({ left: { scrollLeft: 0, scrollTop: 0 }, right: { scrollLeft: 0, scrollTop: 0 } });
  const follow = (side) => (event) => {
    const peer = side === 'left' ? 'right' : 'left';
    const other = columns.current[peer];
    if (!other) return;
    for (const axis of ['scrollLeft', 'scrollTop']) {
      const value = event.currentTarget[axis];
      if (offsets.current[side][axis] === value) continue;
      offsets.current[side][axis] = value;
      other[axis] = value;
      offsets.current[peer][axis] = other[axis];
    }
  };
  return jsx('div', {
    className: 'dab-diff-columns',
    children: ['left', 'right'].map((side) => jsx('div', {
      className: 'dab-diff-column',
      'data-diff-side': side,
      ref: (element) => { columns.current[side] = element; },
      onScroll: follow(side),
      children: paired.map((hunk, position) => jsxs('section', {
        className: 'dab-diff-hunk',
        children: [
          jsx('div', { className: 'dab-diff-hunk-header', 'data-diff-hunk-header': '', children: hunk.header }),
          hunk.rows.map((row, at) => {
            const cell = row[side];
            const spans = cell === undefined
              ? undefined
              : highlights[position]?.[side === 'left' ? 'old' : 'new']?.get(cell.no);
            return jsxs('div', {
              className: 'dab-diff-side-line ' + (cell === undefined ? 'dab-diff-empty' : 'dab-diff-' + cell.kind),
              'data-diff-line': splitRowKind(row),
              children: [
                jsx('span', { className: 'dab-diff-number', children: cell?.no ?? '' }),
                jsx(DiffText, { text: cell?.text ?? '', spans }),
              ],
            }, at);
          }),
        ],
      }, position)),
    }, side)),
  });
}

function FileDiff({ file, split, wrap, t }) {
  const { hunks, truncated } = useMemo(() => renderedHunks(file?.hunks || []), [file?.hunks]);
  const highlighter = useCodeHighlighter(languageForPath(file?.path || ''));
  const highlights = useMemo(() => hunks.map((hunk) => hunkHighlights(hunk, highlighter)), [hunks, highlighter]);
  if (!file) return jsx('p', { className: 'dab-diff-status', children: t('diff.missing') });
  const hasAdditions = hunks.some((hunk) => hunk.lines.some((line) => line.startsWith('+')));
  const hasDeletions = hunks.some((hunk) => hunk.lines.some((line) => line.startsWith('-')));
  const oneSided = hasAdditions !== hasDeletions;
  const effectiveSplit = Boolean(split) && !oneSided;
  const noteKey = !file.before ? 'diff.created' : (!file.after ? 'diff.deleted' : (!hunks.length ? 'diff.unchanged' : null));

  return jsxs('div', {
    className: 'dab-diff-body',
    'data-review-view': effectiveSplit ? 'split' : 'unified',
    'data-review-wrap': wrap || undefined,
    children: [
      noteKey && jsx('p', {
        className: 'dab-diff-note',
        'data-diff-note': hunks.length === 0 ? 'empty' : 'metadata',
        children: t(noteKey),
      }),
      file.truncated && jsx('p', { className: 'dab-diff-note', children: t('diff.truncated') }),
      truncated && jsx('p', {
        className: 'dab-diff-note',
        'data-diff-truncated': '',
        children: t('diff.truncatedCount', { count: String(MAX_RENDERED_LINES) }),
      }),
      effectiveSplit && !wrap
        ? jsx(SplitColumns, { hunks, highlights })
        : hunks.map((hunk, position) => {
          const highlighted = highlights[position];
          return jsxs('section', {
            className: 'dab-diff-hunk',
            children: [
              jsx('div', { className: 'dab-diff-hunk-header', 'data-diff-hunk-header': '', children: hunkHeaderText(hunk) }),
              effectiveSplit
                ? splitRows(hunk).map((row, at) => jsxs('div', {
                  className: 'dab-diff-split-line',
                  'data-diff-line': splitRowKind(row),
                  children: [
                    jsxs('span', {
                      className: 'dab-diff-cell ' + (row.left === undefined ? 'dab-diff-empty' : 'dab-diff-' + row.left.kind),
                      children: [
                        jsx('span', { className: 'dab-diff-number', children: row.left?.no ?? '' }),
                        jsx(DiffText, {
                          text: row.left?.text ?? '',
                          spans: row.left === undefined ? undefined : highlighted?.old?.get(row.left.no),
                        }),
                      ],
                    }),
                    jsxs('span', {
                      className: 'dab-diff-cell ' + (row.right === undefined ? 'dab-diff-empty' : 'dab-diff-' + row.right.kind),
                      children: [
                        jsx('span', { className: 'dab-diff-number', children: row.right?.no ?? '' }),
                        jsx(DiffText, {
                          text: row.right?.text ?? '',
                          spans: row.right === undefined ? undefined : highlighted?.new?.get(row.right.no),
                        }),
                      ],
                    }),
                  ],
                }, at))
                : hunkRows(hunk).map((row, at) => jsxs('div', {
                  className: 'dab-diff-line dab-diff-' + row.kind,
                  'data-diff-line': row.kind,
                  children: [
                    jsx('span', { className: 'dab-diff-number', children: row.old ?? '' }),
                    jsx('span', { className: 'dab-diff-number', children: row.new ?? '' }),
                    jsx('span', {
                      className: 'dab-diff-sign',
                      children: row.kind === 'add' ? '+' : (row.kind === 'del' ? '-' : ' '),
                    }),
                    jsx(DiffText, {
                      text: row.text,
                      spans: row.kind === 'add' ? highlighted?.new?.get(row.new) : highlighted?.old?.get(row.old),
                    }),
                  ],
                }, at)),
            ],
          }, position);
        }),
    ],
  });
}

// =========================================================================
// Turn-Tail Compact ChangedFiles Card (60px collapsed + HoverCard preview)
// =========================================================================

function DiffCounts({ added, deleted, t }) {
  return jsxs(Fragment, {
    children: [
      jsx('span', { className: 'dab-cf-added', children: t('changes.added', { count: GROUPED_NUM.format(added) }) }),
      jsx('span', { className: 'dab-cf-deleted', children: t('changes.deleted', { count: GROUPED_NUM.format(deleted) }) }),
    ],
  });
}

function ChangedFileHoverPreview({ file, t }) {
  return jsxs('div', {
    className: 'dab-diff-root dab-cf-preview',
    'data-changes-hover-preview': '',
    children: [
      jsx('div', {
        className: 'dab-diff-header',
        children: jsx(PathLabel, { path: file.display || file.path, className: 'dab-cf-preview-path' }),
      }),
      jsx(FileDiff, { file, split: false, wrap: false, t }),
    ],
  });
}

const EMPTY_TURN_NODES = [];

function sameTurnNodes(left, right) {
  return left.length === right.length && left.every((node, index) => node === right[index]);
}

function selectTurnDiffNodes(snapshot, turnNumber) {
  const keys = snapshot?.locations?.getTurn?.(turnNumber);
  if (!keys || !keys.length) return EMPTY_TURN_NODES;
  const selected = selectTurnFileNodes(keys.map((key) => snapshot?.nodes?.get?.(key)));
  return selected.length ? selected : EMPTY_TURN_NODES;
}

function selectSessionLinkMeta(snapshot, fallbackSessionId) {
  let sessionId = fallbackSessionId || '';
  let isRemote = false;
  const values = snapshot?.nodes?.values?.();
  if (values) {
    for (const node of values) {
      if (node?.kind !== EXT_TOOL_NODE_KIND) continue;
      if (!sessionId && node.data?.sessionId) sessionId = node.data.sessionId;
      if (node.data?.isRemote === true) isRemote = true;
      if (sessionId && isRemote) break;
    }
  }
  return sessionId + '\0' + (isRemote ? '1' : '0');
}

function ExternalTurnTailView({
  turn,
  openFile,
  sessionId,
  useChat,
  useSessions,
  fileLinks,
  turnChanges,
  openChangesReview,
}) {
  const { t } = useBridgeI18n();
  const cardRef = useRef(null);
  const marker = useRef(null);
  const pathDescId = useId();
  const [expanded, setExpanded] = useState(false);

  const turnNumber = turn?.turn ?? turn;
  const currentNodes = useChat((snapshot) => selectTurnDiffNodes(snapshot, turnNumber), sameTurnNodes);
  const metaKey = useChat((snapshot) => selectSessionLinkMeta(snapshot, sessionId));
  const sep = metaKey.indexOf('\0');
  const trackedSessionId = sep >= 0 ? metaKey.slice(0, sep) : (sessionId || '');
  const isRemote = sep >= 0 && metaKey.slice(sep + 1) === '1';
  const cwd = typeof useSessions === 'function'
    ? useSessions((sessions) => sessions?.byId?.[trackedSessionId]?.cwd)
    : undefined;

  const hasNativeDeliverables = Boolean(turn?.data?.get?.('deliverables')?.changes);
  const files = useMemo(
    () => (hasNativeDeliverables ? [] : groupChangedFiles(currentNodes, trackedSessionId || sessionId, cwd)),
    [hasNativeDeliverables, currentNodes, trackedSessionId, sessionId, cwd]
  );

  useEffect(
    () => fileLinks?.track(marker.current, { sessionId: trackedSessionId, openFile, isRemote }),
    [fileLinks, openFile, trackedSessionId, isRemote]
  );

  useEffect(() => {
    if (!turnChanges || !trackedSessionId || !Number.isSafeInteger(turnNumber) || turnNumber < 1) return;
    if (files.length > 0) {
      turnChanges.recordTurn(trackedSessionId, turnNumber, files, { cwd, isRemote });
    }
  }, [turnChanges, trackedSessionId, turnNumber, files, cwd, isRemote]);

  const hiddenMarker = jsx('span', { ref: marker, hidden: true });
  if (!files.length) return hiddenMarker;

  const totalAdded = files.reduce((sum, f) => sum + f.added, 0);
  const totalDeleted = files.reduce((sum, f) => sum + f.deleted, 0);
  const singleFile = files.length === 1 ? files[0] : undefined;
  const foldable = files.length > COLLAPSED_ROWS;
  const rows = foldable && !expanded ? files.slice(0, COLLAPSED_ROWS) : files;

  const openReview = (index) => {
    if (!trackedSessionId || !Number.isSafeInteger(turnNumber)) return;
    turnChanges?.recordTurn(trackedSessionId, turnNumber, files, { cwd, isRemote });
    openChangesReview?.({ sessionId: trackedSessionId, turn: turnNumber }, index);
  };

  const header = jsxs('button', {
    type: 'button',
    className: 'dab-cf-header',
    'aria-label': singleFile ? t('changes.viewDiff', { name: singleFile.display }) : t('changes.openReview'),
    'aria-describedby': singleFile ? pathDescId : undefined,
    onClick: () => openReview(0),
    children: [
      jsx('span', {
        className: 'dab-cf-tile',
        children: singleFile
          ? jsx(FileTypeIcon, { path: singleFile.path, size: 20 })
          : jsx(FileTypeIcon, { kind: 'code', size: 20 }),
      }),
      jsxs('span', {
        className: 'dab-cf-titles',
        children: [
          jsx('span', {
            className: 'dab-cf-title',
            children: singleFile
              ? t('changes.singleTitle', { name: singleFile.basename })
              : t('changes.title', { count: String(files.length) }),
          }),
          jsxs('span', {
            className: 'dab-cf-stat',
            children: [
              jsx('span', {
                className: 'dab-cf-stat-counts',
                children: jsx(DiffCounts, { added: totalAdded, deleted: totalDeleted, t }),
              }),
              jsx('span', { className: 'dab-cf-preview-hint', children: t('changes.preview') }),
            ],
          }),
        ],
      }),
    ],
  });

  return jsxs(Fragment, {
    children: [
      hiddenMarker,
      jsxs('div', {
        ref: cardRef,
        className: 'dab-cf-card',
        'data-changed-files': '',
        'data-single': singleFile ? 'true' : undefined,
        children: [
          singleFile
            ? jsxs(Fragment, {
              children: [
                jsx(HoverCard, {
                  variant: 'preview',
                  widthAnchorRef: cardRef,
                  openDelayMs: 500,
                  anchor: header,
                  content: jsx(ChangedFileHoverPreview, { file: singleFile, t }),
                }),
                jsx('span', { id: pathDescId, hidden: true, children: singleFile.path }),
              ],
            })
            : header,
          !singleFile && jsx('ul', {
            className: 'dab-cf-list',
            children: rows.map((file, index) => jsxs('li', {
              children: [
                jsx(HoverCard, {
                  variant: 'preview',
                  widthAnchorRef: cardRef,
                  openDelayMs: 500,
                  content: jsx(ChangedFileHoverPreview, { file, t }),
                  anchor: jsxs('button', {
                    type: 'button',
                    className: 'dab-cf-row',
                    'aria-label': t('changes.viewDiff', { name: file.display }),
                    'aria-describedby': pathDescId + '-' + index,
                    onClick: () => openReview(index),
                    children: [
                      jsx('span', { className: 'dab-cf-path', children: file.display }),
                      jsx('span', {
                        className: 'dab-cf-counts',
                        children: jsx(DiffCounts, { added: file.added, deleted: file.deleted, t }),
                      }),
                    ],
                  }),
                }),
                jsx('span', { id: pathDescId + '-' + index, hidden: true, children: file.path }),
              ],
            }, file.path)),
          }),
          foldable && jsxs('button', {
            type: 'button',
            className: 'dab-cf-toggle',
            'aria-expanded': expanded,
            'aria-label': t(expanded ? 'changes.collapseAria' : 'changes.expandAria', { count: String(files.length) }),
            onClick: () => setExpanded((value) => !value),
            children: [
              jsx('span', { children: t(expanded ? 'changes.collapse' : 'changes.all', { count: String(files.length) }) }),
              expanded ? jsx(IconChevronUpOutlineRegular, {}) : jsx(IconChevronDownOutlineRegular, {}),
            ],
          }),
        ],
      }),
    ],
  });
}

// =========================================================================
// Right Sidebar Changes Review Tab (1:1 parity with native ReviewTab)
// =========================================================================

function navigatedIndex(params) {
  const index = params?.index;
  return typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 ? index : undefined;
}

function ExternalChangesReviewTab({
  useTabInfo,
  sessionId,
  useSessions,
  useStore,
  actions,
  useTurnChanges,
}) {
  const { t } = useBridgeI18n();
  const { tab } = useTabInfo();
  const { navigation, signal } = tab;
  const coordinates = useMemo(() => parseChangesReviewAddress(tab.contentId), [tab.contentId]);
  const targetSessionId = coordinates?.sessionId || sessionId;
  const targetTurn = coordinates?.turn;
  const cwd = typeof useSessions === 'function'
    ? useSessions((sessions) => sessions?.byId?.[targetSessionId]?.cwd)
    : undefined;
  const summary = useTurnChanges((map) => (
    coordinates ? map[turnChangesKey(coordinates.sessionId, coordinates.turn)] : undefined
  ));
  const tabState = useStore((store) => store.byTab[tab.id]);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    if (tabState?.navigated === navigation?.revision) return;
    actions.navigated(tab.id, navigation?.revision ?? 0, navigatedIndex(navigation?.params) ?? tabState?.index ?? 0);
  }, [tabState, navigation?.revision, navigation?.params, actions, tab.id]);

  useEffect(() => {
    if (!signal) return;
    const forget = () => actions.forget(tab.id);
    signal.addEventListener('abort', forget, { once: true });
    return () => signal.removeEventListener('abort', forget);
  }, [signal, actions, tab.id]);

  const files = summary?.files || [];
  const index = tabState !== undefined && files[tabState.index] !== undefined ? tabState.index : 0;
  const file = files[index];
  const split = tabState?.split !== false;
  const wrap = tabState?.wrap === true;

  const openWholeFile = () => {
    if (!file) return;
    const lineOpts = file.lineStart ? { params: { line: file.lineStart } } : undefined;
    if (file.isRemote) {
      tab.actions.openResource(remoteFileAddress(targetSessionId, file.path), lineOpts);
    } else {
      tab.actions.openResource(localFileAddress(targetSessionId, cwd || summary?.cwd, file.path), lineOpts);
    }
  };

  return jsxs('div', {
    className: 'dab-diff-root dab-review-root',
    'data-changes-review': '',
    'data-review-state': file ? 'ready' : 'missing',
    children: [
      jsxs('div', {
        className: 'dab-diff-header',
        children: [
          !file
            ? jsx('span', {
              className: 'dab-review-selector-label',
              children: targetTurn ? t('review.title', { turn: String(targetTurn) }) : tab.title,
            })
            : jsx(Menu, {
              className: 'dab-review-selector',
              open: menuOpen,
              autoFocus: true,
              portal: true,
              align: 'start',
              dense: true,
              onClose: () => setMenuOpen(false),
              anchor: jsxs('button', {
                type: 'button',
                className: 'dab-review-selector-btn',
                'aria-haspopup': 'menu',
                'aria-expanded': menuOpen,
                'aria-label': t('review.selectFile'),
                title: file.display,
                'data-review-file': file.path,
                onClick: () => setMenuOpen((value) => !value),
                children: [
                  jsx(PathLabel, { path: file.display }),
                  jsx(IconChevronDownOutlineRegular, { size: 12 }),
                ],
              }),
              items: files.map((entry, at) => ({
                id: String(at),
                label: jsxs('span', {
                  className: 'dab-review-menu-item',
                  children: [
                    jsx('span', { className: 'dab-review-menu-path', children: entry.display }),
                    jsx('span', {
                      className: 'dab-review-menu-counts',
                      children: jsx(DiffCounts, { added: entry.added, deleted: entry.deleted, t }),
                    }),
                  ],
                }),
              })),
              selectedId: String(index),
              onSelect: (id) => {
                actions.selected(tab.id, Number(id));
                setMenuOpen(false);
              },
            }),
          file && jsx('span', {
            className: 'dab-review-counts',
            children: jsx(DiffCounts, { added: file.added, deleted: file.deleted, t }),
          }),
          jsxs('span', {
            className: 'dab-review-tools',
            children: [
              jsx(Tooltip, {
                label: t(split ? 'review.unified' : 'review.split'),
                side: 'bottom',
                delayMs: 500,
                children: jsx('button', {
                  type: 'button',
                  className: 'dab-review-tool',
                  'aria-pressed': split,
                  'aria-label': t('review.splitAria'),
                  'data-review-tool': 'split',
                  onClick: () => actions.toggledSplit(tab.id),
                  children: jsx(IconCompareSplitOutlineRegular, { className: 'dab-review-compare-icon' }),
                }),
              }),
              jsx(Tooltip, {
                label: t(wrap ? 'review.nowrap' : 'review.wrap'),
                side: 'bottom',
                delayMs: 500,
                children: jsx('button', {
                  type: 'button',
                  className: 'dab-review-tool',
                  'aria-pressed': wrap,
                  'aria-label': t('review.wrapAria'),
                  'data-review-tool': 'wrap',
                  onClick: () => actions.toggledWrap(tab.id),
                  children: wrap ? jsx(IconNowrapFillRegular, {}) : jsx(IconWrapFillRegular, {}),
                }),
              }),
              file && jsx(Tooltip, {
                label: t('review.openFile'),
                side: 'bottom',
                delayMs: 500,
                children: jsx('button', {
                  type: 'button',
                  className: 'dab-review-tool',
                  'aria-label': t('review.openFileAria', { name: file.display }),
                  'data-review-tool': 'open-file',
                  onClick: openWholeFile,
                  children: jsx(IconInspectOutlineRegular, {}),
                }),
              }),
            ],
          }),
        ],
      }),
      file
        ? jsx(FileDiff, { file, split, wrap, t })
        : jsx('p', { className: 'dab-diff-status', children: t('diff.missing') }),
    ],
  });
}

// =========================================================================
// Collapsed Drawer External Tool Call Row (1:1 parity with native ToolRow)
// =========================================================================

function parseReadOutputLines(output) {
  const raw = splitContentLines(output);
  if (!raw.length) return [];
  const numbered = raw.every((line) => /^\s*\d+(?:[:\t|]|(?:\s*\u2192))/.test(line));
  if (numbered) {
    return raw.map((line, index) => {
      const m = line.match(/^\s*(\d+)(?:[:\t|]\s?|\s*\u2192\s?)(.*)$/);
      return { number: m ? Number(m[1]) : index + 1, text: m ? m[2] : line };
    });
  }
  return raw.map((text, index) => ({ number: index + 1, text }));
}

function parseToolJson(value) {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function parseToolResult(output) {
  const result = parseToolJson(output);
  const content = result?.content;
  const text = Array.isArray(content) && content.length === 1 && content[0]?.type === 'text' ? content[0].text : undefined;
  const inner = result?.structuredContent ?? parseToolJson(text);
  if (inner && typeof inner === 'object') return result.isError ? { ...inner, isError: true } : inner;
  if (typeof text === 'string') return result.isError ? { error: text, isError: true } : { output: text };
  return result;
}

function looksLikePath(text) {
  const path = text.replace(/^[a-z]:(?=[/\\])/i, '');
  return !/[:<>|?*"\u0000-\u001f]/.test(path)
    && /[/\\]|\.[\w-]+$|^[A-Z][A-Z0-9_-]+$/.test(path);
}

function parseSearchToolOutput(output) {
  const result = parseToolJson(output);
  const paths = Array.isArray(result) ? result : result?.paths;
  if (Array.isArray(paths) && !result?.error && result?.ok !== false
    && paths.every((path) => typeof path === 'string' && path.trim())) {
    const total = Number.isSafeInteger(result?.total) && result.total >= paths.length ? result.total : paths.length;
    return { kind: 'paths', paths, total, truncated: result?.truncated === true || total > paths.length };
  }
  if (typeof output !== 'string' || !output.trim() || result !== null || /^\s*[\[{]/.test(output)) return null;

  const lines = splitContentLines(output).filter((line) => line.trim() !== '');
  if (!lines.length) return null;
  const files = new Map();
  for (const line of lines) {
    const match = line.match(/^(.+?):([1-9]\d*)(?::(.*))?$/);
    const lineNumber = Number(match?.[2]);
    if (!match || !Number.isSafeInteger(lineNumber) || (!looksLikePath(match[1]) && !/^[\w-]+$/.test(match[1]))) break;
    const path = match[1];
    if (!files.has(path)) files.set(path, { path, matches: [] });
    files.get(path).matches.push({ lineNumber, line: match[3] ?? '' });
  }
  const total = [...files.values()].reduce((count, file) => count + file.matches.length, 0);
  if (total === lines.length) return { kind: 'matches', files: [...files.values()], total, truncated: false };
  const pathLines = lines.map((line) => line.trim());
  if (!total && pathLines.every(looksLikePath)) {
    return { kind: 'paths', paths: pathLines, total: pathLines.length, truncated: false };
  }
  return null;
}

function parseWebToolOutput(output) {
  const result = parseToolResult(output);
  if (!result || result.isError || result.error || result.ok === false) return null;
  const { answer, sources, url, statusCode, truncated } = result;
  if (typeof url === 'string' && url.trim() && Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599) {
    return { kind: 'fetch', url, statusCode, truncated: truncated === true };
  }
  if ((sources !== undefined ? Array.isArray(sources) : typeof answer === 'string')
    && (answer === undefined || typeof answer === 'string')
    && (sources ?? []).every((source) => typeof source?.url === 'string' && source.url.trim()
      && ['title', 'snippet', 'publishedAt'].every((key) => source[key] == null || typeof source[key] === 'string'))) {
    return { kind: 'search', answer, sources: sources ?? [], truncated: truncated === true };
  }
  return null;
}

function buildSearchLabels(t) {
  return {
    pathsSummary: (shown, total, truncated) => t(truncated ? 'tool.search.pathsTruncated' : 'tool.search.paths', { shown, total }),
    matchesSummary: (shown, total, files, truncated) => t(truncated ? 'tool.search.matchesTruncated' : 'tool.search.matches', { shown, total, files }),
    noResults: t('tool.search.noResults'),
    copy: t('common.copy'),
    copied: t('common.copied'),
    collapseAria: t('tool.search.collapse'),
    expandAria: (hidden) => t('tool.search.expand', { hidden }),
    collapse: t('tool.search.collapse'),
    expand: (hidden) => t('tool.search.expand', { hidden }),
  };
}

function buildWebLabels(t) {
  return {
    noResults: t('tool.search.noResults'),
    sourcesTruncated: t('tool.web.sourcesTruncated'),
    http: t('tool.web.http'),
    contentTruncated: t('tool.web.contentTruncated'),
    markdown: {
      code: { copyLabel: t('common.copy'), copiedLabel: t('common.copied') },
      footnotes: t('tool.web.footnotes'),
    },
  };
}

function firstText(...values) {
  return values.find((value) => typeof value === 'string' && value.trim());
}

function parseSubagentToolResult(data) {
  const input = parseToolJson(data.input);
  const result = parseToolResult(data.output);
  const inputIds = Array.isArray(input?.child_ids) ? input.child_ids.filter((id) => firstText(id)) : [];
  const results = Array.isArray(result?.results) ? result.results : [];
  const entries = results.length ? results : inputIds.length > 1 ? inputIds.map((childId) => ({ ...result, childId })) : [result];
  return entries.map((entry, index) => {
    const childId = firstText(entry?.childId, entry?.child_id, input?.child_id, input?.childId, inputIds[index])?.trim();
    const name = firstText(entry?.label, entry?.name, input?.label, input?.name);
    const model = [...new Set([
      firstText(entry?.target, input?.target), firstText(entry?.provider, input?.provider), firstText(entry?.model, input?.model),
    ].filter(Boolean))].join(' / ');
    const error = firstText(entry?.diagnostic, entry?.error?.message, entry?.error, data.error);
    return {
      childId, name, model, error,
      status: firstText(entry?.status) || (entry?.ok === false || entry?.isError || error ? 'error' : undefined),
      delivery: firstText(entry?.delivery),
      autoNotify: entry?.autoNotify ?? (entry?.status === 'running' ? result?.autoNotify : undefined),
      output: firstText(entry?.output, typeof entry?.autoNotify !== 'boolean' ? entry?.message : undefined,
        typeof data.output === 'string' && result == null && (childId || name || model) ? data.output : undefined),
    };
  }).filter((entry) => Object.values(entry).some((value) => value !== undefined && value !== ''))
    .map((entry) => ({ ...entry, status: entry.status || data.status }));
}

function subagentButton(t, childId, parentSessionId, openSubagent) {
  if (!childId || typeof openSubagent !== 'function') return null;
  return jsx(Button, {
    size: 'sm',
    className: 'dab-tool-subagent-btn',
    onClick: (event) => {
      event.stopPropagation();
      openSubagent({ parentSessionId, childId });
    },
    children: t('tool.openSubagent'),
  });
}

function SubagentSummary({ entry, action, t }) {
  const { childId, name, model, status, delivery, autoNotify, output, error } = entry;
  const statusKey = { running: 'tool.statusRunning', completed: 'tool.statusCompleted', failed: 'tool.statusFailed', error: 'tool.statusFailed' };
  const note = autoNotify === true ? t('tool.subagent.autoNotify') : autoNotify === false ? t('tool.subagent.noAutoNotify') : '';
  const deliveryText = delivery === 'parent' || delivery === 'caller' ? t('tool.subagent.delivery.' + delivery) : delivery;
  const rows = [
    ['tool.subagent.name', name || childId],
    ['tool.subagent.model', model],
    ['tool.subagent.status', status && (Object.hasOwn(statusKey, status) ? t(statusKey[status]) : status)],
    ['tool.subagent.delivery', [deliveryText, note].filter(Boolean).join(' · ')],
    ['tool.sectionOutput', output?.length > 600 ? output.slice(0, 599) + '…' : output],
    ['tool.sectionError', error],
  ];
  return jsxs('div', {
    className: 'dab-subagent-summary',
    children: [
      jsx('dl', {
        className: 'dab-subagent-summary-fields',
        children: rows.filter(([, value]) => value).map(([label, value]) => jsxs(Fragment, {
          children: [
            jsx('dt', { children: t(label) }),
            jsx('dd', { 'data-error': label === 'tool.sectionError' || undefined, children: value }),
          ],
        }, label)),
      }),
      action,
    ],
  });
}

function ExternalToolNodeView({ node, cwd, openFile, openSubagent, sessionId, fileLinks, useDisclosure }) {
  const { t } = useBridgeI18n();
  const data = node?.data || {};
  const nativeDisclosure = typeof useDisclosure === 'function' ? useDisclosure() : null;
  const [localOpen, setLocalOpen] = useState(false);
  const expanded = nativeDisclosure ? nativeDisclosure.expanded : localOpen;
  const toggleExpand = useCallback(() => {
    if (nativeDisclosure) nativeDisclosure.toggle();
    else setLocalOpen((v) => !v);
  }, [nativeDisclosure]);

  const isRunning = data.status === 'running';
  const isError = data.status === 'failed' || (typeof data.exitCode === 'number' && data.exitCode !== 0);
  const category = resolveToolCategory(data);
  const isSubagent = category === 'spawn' || category === 'message' || category === 'wait';
  const subagents = useMemo(
    () => isSubagent ? parseSubagentToolResult(data) : [],
    [isSubagent, data.input, data.output, data.error, data.status],
  );
  const parentSessionId = sessionId || data.sessionId;
  const rawTarget = NATIVE_ACTION_CATEGORIES.has(category) && typeof data.target === 'string'
    ? translateLegacyToolTarget(data.target)
    : normalizeDisplayPath(data.target, data.isRemote);
  const displayTarget = FILE_LINK_CATEGORIES.has(category) && rawTarget
    ? (relativizeToCwd(rawTarget, cwd) || rawTarget)
    : rawTarget;

  const files = useMemo(
    () => groupChangedFiles([node], sessionId || data.sessionId, cwd),
    [node, sessionId, data.sessionId, cwd]
  );
  const diffs = useMemo(() => files.flatMap((file) => file.diffs), [files]);
  const diffBlocks = useMemo(
    () => files.flatMap((file) => file.diffs.flatMap((diff) => unifiedDiffToDiffBlocks({ ...diff, path: file.display }))),
    [files]
  );
  const diffStats = useMemo(() => (diffs.length ? countDiffs(diffs) : null), [diffs]);
  const diffLabels = useMemo(() => buildDiffLabels(t), [t]);
  const readLabels = useMemo(() => buildReadLabels(t), [t]);
  const terminalLabels = useMemo(() => buildTerminalLabels(t), [t]);

  const hasExitBadge = typeof data.exitCode === 'number' && data.exitCode !== 0;
  const summaryText = displayTarget
    || (isError && !hasExitBadge && data.error ? data.error.replace(/\s+/g, ' ').trim() : '')
    || data.name
    || '';
  const hasDetails = Boolean(data.input || data.output || data.error || data.hostLabel || diffBlocks.length);
  const open = expanded && hasDetails;
  const customLabel = isBuiltinDefaultToolLabel(data.label) ? '' : data.label;
  const labelText = category ? t('tool.cat.' + category) : (customLabel || t('tool.defaultLabel'));
  const statusText = isRunning
    ? t('tool.statusRunning')
    : (isError ? t('tool.statusFailed') : null);

  const canClickFileSummary = Boolean(
    !isRunning && !isError && !hasExitBadge && FILE_LINK_CATEGORIES.has(category) && rawTarget
    && (data.isRemote ? fileLinks?.openRemote : typeof openFile === 'function')
  );
  const targetLine = files[0]?.lineStart || null;
  const onSummaryFileClick = useCallback((event) => {
    event.stopPropagation();
    openLocalOrRemoteFile({
      file: {
        path: rawTarget,
        lineStart: targetLine,
        sessionId: sessionId || data.sessionId,
        isRemote: Boolean(data.isRemote),
      },
      openFile,
      openRemoteFile: (f) => fileLinks?.openRemote(f),
    });
  }, [rawTarget, targetLine, sessionId, data.sessionId, data.isRemote, openFile, fileLinks]);
  const onSummaryLinkKeyDown = useCallback((event) => {
    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
  }, []);

  const readLines = useMemo(
    () => (open && !diffBlocks.length && category === 'read' && data.output && !isError
      ? parseReadOutputLines(data.output)
      : []),
    [open, diffBlocks.length, category, data.output, isError]
  );
  const resultCard = useMemo(() => {
    if (!open || isRunning || isError || data.error || !data.output) return null;
    if (category === 'search' || category === 'glob') {
      const result = parseSearchToolOutput(data.output);
      if (result) return jsx(SearchBlock, { ...result, labels: buildSearchLabels(t), className: 'dab-tool-body-block' });
    } else if (category === 'web') {
      const result = parseWebToolOutput(data.output);
      if (result) return jsx(WebBlock, { ...result, labels: buildWebLabels(t), className: 'dab-tool-body-block' });
    }
    return null;
  }, [open, isRunning, isError, data.error, data.output, category, t]);

  const collapsedContent = summaryText !== '' && jsxs(Fragment, {
    children: [
      jsx('span', { className: 'dab-tool-sep', 'data-shimmer-decoration': '', 'aria-hidden': 'true' }),
      canClickFileSummary
        ? jsx('button', {
          type: 'button',
          className: 'dab-tool-file-link',
          title: rawTarget,
          onClick: onSummaryFileClick,
          onKeyDown: onSummaryLinkKeyDown,
          children: jsx(TextShimmer, { children: summaryText }),
        })
        : jsx('span', {
          className: 'dab-tool-summary' + (isError && !hasExitBadge ? ' dab-tool-summary-error' : ''),
          title: rawTarget || summaryText,
          children: jsx(TextShimmer, { children: summaryText }),
        }),
      hasExitBadge && jsxs(Tag, {
        tone: 'neutral',
        className: 'dab-tool-exit-badge',
        children: [
          jsx('span', { className: 'dab-tool-exit-dot', 'aria-hidden': 'true' }),
          t('tool.exit', { code: data.exitCode }),
        ],
      }),
      diffStats && !isError && jsxs(TextShimmer, {
        className: 'dab-tool-suffix dab-tool-diff-stat',
        children: [
          jsx('span', { className: 'dab-tool-diff-added', children: '+' + diffStats.added }),
          ' ',
          jsx('span', { className: 'dab-tool-diff-removed', children: '-' + diffStats.removed }),
        ],
      }),
    ],
  });

  let expandedBody = null;
  if (open) {
    if (diffBlocks.length > 0) {
      expandedBody = jsxs('div', {
        className: 'dab-tool-body-wrap',
        children: [
          jsx(DiffBlock, {
            diffs: diffBlocks,
            labels: diffLabels,
            maxLines: 9,
            className: 'dab-tool-body-block',
          }),
          diffs.some((diff) => diff.truncated) && jsx('p', {
            className: 'dab-diff-note',
            children: t('diff.truncated'),
          }),
          isError && (data.error || data.output) && jsx('div', {
            className: 'dab-tool-io-card',
            children: jsxs('div', {
              className: 'dab-tool-io-section',
              children: [
                jsx('span', { className: 'dab-tool-io-label', children: t('tool.sectionError') }),
                jsx('span', { className: 'dab-tool-io-text', 'data-error': '', children: data.error || data.output }),
              ],
            }),
          }),
        ],
      });
    } else if (category === 'command' && (data.input || rawTarget)) {
      expandedBody = jsx('div', {
        className: 'dab-tool-body-wrap',
        children: jsx(TerminalBlock, {
          command: data.input || rawTarget,
          output: data.output || data.error || undefined,
          exitCode: typeof data.exitCode === 'number' ? data.exitCode : undefined,
          running: isRunning,
          runStateDot: false,
          maxLines: Infinity,
          labels: terminalLabels,
          className: 'dab-tool-body-block dab-tool-terminal-body',
        }),
      });
    } else if (readLines.length > 0) {
      expandedBody = jsx('div', {
        className: 'dab-tool-body-wrap',
        children: jsx(ReadBlock, {
          label: displayTarget || rawTarget,
          lines: readLines,
          totalLines: readLines.length,
          maxLines: 12,
          lang: languageForPath(rawTarget || ''),
          labels: readLabels,
          className: 'dab-tool-body-block',
        }),
      });
    } else if (subagents.length) {
      expandedBody = jsx('div', {
        className: 'dab-tool-body-wrap',
        children: subagents.map((entry, index) => jsx(SubagentSummary, {
          entry, t,
          action: subagents.length > 1 ? subagentButton(t, entry.childId, parentSessionId, openSubagent) : null,
        }, index)),
      });
    } else if (resultCard) {
      expandedBody = jsx('div', { className: 'dab-tool-body-wrap', children: resultCard });
    } else {
      const inputText = data.input || rawTarget || '';
      const outText = data.output || '';
      const errText = data.error || '';
      expandedBody = jsx('div', {
        className: 'dab-tool-body-wrap',
        children: jsxs('div', {
          className: 'dab-tool-io-card',
          children: [
            inputText && jsxs('div', {
              className: 'dab-tool-io-section',
              children: [
                jsx('span', {
                  className: 'dab-tool-io-label',
                  children: category === 'command' ? t('tool.sectionCommand') : t('tool.sectionInput'),
                }),
                jsx('span', { className: 'dab-tool-io-text', children: inputText }),
              ],
            }),
            inputText && (outText || errText) && jsx('span', { className: 'dab-tool-io-divider', 'aria-hidden': 'true' }),
            outText && jsxs('div', {
              className: 'dab-tool-io-section',
              children: [
                jsx('span', { className: 'dab-tool-io-label', children: t('tool.sectionOutput') }),
                jsx('span', { className: 'dab-tool-io-text', children: outText }),
              ],
            }),
            outText && errText && jsx('span', { className: 'dab-tool-io-divider', 'aria-hidden': 'true' }),
            errText && jsxs('div', {
              className: 'dab-tool-io-section',
              children: [
                jsx('span', { className: 'dab-tool-io-label', children: t('tool.sectionError') }),
                jsx('span', { className: 'dab-tool-io-text', 'data-error': '', children: errText }),
              ],
            }),
          ],
        }),
      });
    }
  }

  return jsxs('div', {
    className: 'dab-tool-root',
    'data-ext-tool-call': data.callId || '',
    'data-ext-tool-status': data.status || 'running',
    children: [
      statusText && jsx('span', { className: 'dab-sr-only', children: statusText }),
      jsx(DisclosureRow, {
        rowClassName: 'dab-tool-row',
        leadingClassName: 'dab-tool-leading',
        titleClassName: 'dab-tool-title',
        icon: renderToolCategoryIcon(category),
        title: labelText,
        running: isRunning,
        open,
        expandable: hasDetails,
        expandOnRowClick: true,
        keepContentWhenOpen: true,
        onToggle: toggleExpand,
        collapsedContent,
        headerAccessory: subagents.length === 1 ? subagentButton(t, subagents[0].childId, parentSessionId, openSubagent) : null,
        children: expandedBody,
      }),
    ],
  });
}

function ExternalChangesReviewTabTitle({ useTabInfo }) {
  const { t } = useBridgeI18n();
  const { tab } = useTabInfo();
  const parsed = parseChangesReviewAddress(tab?.contentId);
  const label = parsed?.turn ? t('review.title', { turn: String(parsed.turn) }) : (tab?.title || '');
  return jsx(Fragment, { children: label });
}

module.exports = {
  EXT_TOOL_EVENT_TYPE,
  EXT_TOOL_NODE_KIND,
  CHANGES_REVIEW_TAB_ID,
  CHANGES_REVIEW_TAB_KIND,
  changesReviewAddress,
  parseChangesReviewAddress,
  changesReviewTabDefinition,
  createReviewStore,
  createTurnChangesRegistry,
  mergeExternalToolState,
  parseUnifiedDiffToHunks,
  unifiedDiffToDiffBlocks,
  diffOpeningLine,
  groupChangedFiles,
  selectTurnFileNodes,
  selectTurnDiffNodes,
  selectSessionLinkMeta,
  FileDiff,
  ExternalTurnTailView,
  ExternalChangesReviewTab,
  ExternalChangesReviewTabTitle,
  ExternalToolNodeView,
};
