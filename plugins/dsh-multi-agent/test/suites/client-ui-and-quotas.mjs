import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import { BridgeStore } from '../../src/store.js';
import { HostRunner, WINDOWS_DRIVES_VIRTUAL_ROOT, buildLocalCrumbs } from '../../src/host-runner.js';
import {
  QuotaManager,
  normalizeCodexRateLimits,
  mergeCodexRateLimitUpdate,
  normalizeAntigravityQuota,
  parseAntigravityTokenFile,
  resolveHostProxyConfig,
  shouldBypassProxy,
  httpsPostJson,
} from '../../src/quota-manager.js';
import { CLIENT_MODULE_FILES, runBuildClient } from '../../scripts/build-client.mjs';
import { EXTERNAL_TOOL_EVENT_TYPE } from '../../src/tool-trajectory.js';
import { apply as applyPlugin } from '../../src/index.js';
import filePaths from '../../src/client/modules/file-paths.cjs';

export async function run({ test, tmpRoot, REPO_ROOT }) {
  await test('Native ChangedFiles card, Right Sidebar ReviewTab & RemoteFileTab, and DisclosureRow ToolRow follow DSH 0.2.2-rc.5 contracts', async () => {
    const jsx = (type, props, key) => ({ type, props, key });
    const slots = { Fragment: Symbol('Fragment') };
    const t = (key, params = {}) => [key, ...Object.values(params)].join(':');
    let state;
    let cursor;
    let effects;
    let idCounter = 0;
    const react = {
      ...slots,
      useState(initial) {
        const i = cursor++;
        if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial;
        const store = state;
        return [store[i], (value) => { store[i] = typeof value === 'function' ? value(store[i]) : value; }];
      },
      useEffect(effect) { effects.push(effect); },
      useRef(initial) {
        const i = cursor++;
        if (!(i in state)) state[i] = { current: initial };
        return state[i];
      },
      useMemo(fn) { return fn(); },
      useCallback(fn) { return fn; },
      useId() {
        const i = cursor++;
        if (!(i in state)) state[i] = 'id-' + (++idCounter);
        return state[i];
      },
    };
    const render = (Component, props, store = []) => {
      state = store;
      cursor = 0;
      effects = [];
      return { view: Component(props), effects };
    };
    function flatten(node) {
      if (Array.isArray(node)) return node.flatMap(flatten);
      if (!node || typeof node !== 'object') return [];
      return [
        node,
        ...flatten(node.props?.children),
        ...flatten(node.props?.collapsedContent),
        ...flatten(node.props?.anchor),
        ...flatten(node.props?.content),
      ];
    }
    const find = (node, type) => flatten(node).find((child) => child.type === type || child.type?.name === type);
    const copied = [];
    const primitives = {
      Button: Symbol('Button'),
      DiffBlock: Symbol('DiffBlock'),
      DisclosureRow: Symbol('DisclosureRow'),
      FileTypeIcon: Symbol('FileTypeIcon'),
      HoverCard: Symbol('HoverCard'),
      Menu: Symbol('Menu'),
      PathLabel: Symbol('PathLabel'),
      ReadBlock: Symbol('ReadBlock'),
      SearchBlock: Symbol('SearchBlock'),
      Tag: Symbol('Tag'),
      TerminalBlock: Symbol('TerminalBlock'),
      TextShimmer: Symbol('TextShimmer'),
      Tooltip: Symbol('Tooltip'),
      WebBlock: Symbol('WebBlock'),
      IconApiOutlineRegular: Symbol('IconApi'),
      IconBranchOutlineRegular: Symbol('IconBranch'),
      IconBrowseOutlineRegular: Symbol('IconBrowse'),
      IconCheckOutlineRegular: Symbol('IconCheck'),
      IconChecklistOutlineRegular: Symbol('IconChecklist'),
      IconChevronDownOutlineRegular: Symbol('IconChevronDown'),
      IconChevronUpOutlineRegular: Symbol('IconChevronUp'),
      IconClockOutlineRegular: Symbol('IconClock'),
      IconCodeOutlineRegular: Symbol('IconCode'),
      IconCompareSplitOutlineRegular: Symbol('IconCompareSplit'),
      IconCopyOutlineRegular: Symbol('IconCopy'),
      IconCordisPluginOutlineRegular: Symbol('IconCordisPlugin'),
      IconEditOutlineRegular: Symbol('IconEdit'),
      IconFolderCloseRegular: Symbol('IconFolderClose'),
      IconGlobeOutlineRegular: Symbol('IconGlobe'),
      IconInspectOutlineRegular: Symbol('IconInspect'),
      IconNowrapFillRegular: Symbol('IconNowrap'),
      IconQuestionOutlineRegular: Symbol('IconQuestion'),
      IconRefreshOutlineRegular: Symbol('IconRefresh'),
      IconSearchOutlineRegular: Symbol('IconSearch'),
      IconSparkleRegular: Symbol('IconSparkle'),
      IconWrapFillRegular: Symbol('IconWrap'),
      languageForPath: () => 'typescript',
      useCodeHighlighter: () => () => undefined,
      useClipboardCopy: (text) => ({ copied: false, onCopy: () => { copied.push(text); } }),
      writeClipboard: async (text) => { copied.push(text); return true; },
    };
    const clientStore = {
      createSnapshotStore(init) {
        let value = init;
        const listeners = new Set();
        return {
          getSnapshot: () => value,
          subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
          set: (next) => { value = next; for (const fn of listeners) fn(); },
          update: (mutator) => {
            const draft = structuredClone(value);
            mutator(draft);
            value = draft;
            for (const fn of listeners) fn();
          },
        };
      },
      defineStore(spec) { return spec; },
    };
    const requests = [];
    let reply;
    let failure;
    const modules = new Map([
      ['react', react], ['react/jsx-runtime', { jsx, jsxs: jsx }],
      ['@deepseek-ai/dsh-client-ui-primitives', primitives],
      ['@deepseek-ai/dsh-client-store', clientStore],
      ['./file-paths.cjs', filePaths],
      ['./i18n.cjs', { useBridgeI18n: () => ({ t }), isBuiltinDefaultToolLabel: () => false, translateLegacyToolTarget: (v) => v }],
      ['./api.cjs', {
        basenameOfPath(p) {
          const clean = String(p || '').replace(/[\\/]+$/, '');
          const parts = clean.split(/[\\/]/);
          return parts[parts.length - 1] || clean;
        },
        async apiCall(endpoint, body, options) {
          requests.push({ endpoint, body, signal: options.signal });
          if (failure) throw new Error(failure);
          return reply;
        },
      }],
    ]);
    function loadClientModule(name) {
      const id = './' + name;
      const module = { exports: {} };
      const require = (key) => {
        assert.ok(modules.has(key), key);
        return modules.get(key);
      };
      const code = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'modules', name), 'utf8');
      new Function('require', 'module', code)(require, module);
      modules.set(id, module.exports);
      return module.exports;
    }
    const preview = loadClientModule('file-preview.cjs');
    const tools = loadClientModule('tool-rows.cjs');

    // 1. Labels & URI address helpers
    const labels = preview.buildDiffLabels(t);
    assert.deepEqual(Object.keys(labels), [
      'codeLabel', 'wrapLabel', 'unwrapLabel', 'copy', 'copied', 'collapse', 'collapseAria', 'expand', 'expandAria',
    ]);
    assert.equal(labels.expand(10), 'code.expand:10');
    assert.equal(preview.buildReadLabels(t).window(5, 20), 'code.window:5:20');
    assert.equal(preview.buildTerminalLabels(t).exitCode(2), 'tool.exit:2');
    for (const samplePath of ['/home/alice/my dir/a.ts', 'src/sub/file.js', 'D:/demo/a.ts']) {
      const addr = preview.remoteFileAddress('sess-1', samplePath);
      assert.deepEqual(preview.parseRemoteFileAddress(addr), { sessionId: 'sess-1', path: samplePath });
    }
    assert.equal(preview.localFileAddress('sess-1', 'D:\\demo', 'D:/demo/src/a.ts'), 'dsh-resource://file/session/sess-1/src/a.ts');
    assert.equal(preview.relativizeToCwd('D:/demo/src/a.ts', 'D:\\demo'), 'src/a.ts');
    assert.deepEqual(
      tools.parseChangesReviewAddress(tools.changesReviewAddress({ sessionId: 'sess-1', turn: 3 })),
      { sessionId: 'sess-1', turn: 3 }
    );
    assert.equal(tools.changesReviewTabDefinition(t).title(tools.changesReviewAddress({ sessionId: 'sess-1', turn: 3 })), 'review.title:3');
    assert.equal(preview.remoteFileTabDefinition().title(preview.remoteFileAddress('sess-1', '/home/alice/demo.ts')), 'demo.ts');

    // 2. Unified diff parsing & hunk extraction
    const diff = {
      path: '/D:\\demo\\a.ts', added: 3, removed: 1, truncated: true,
      unifiedDiff:
        'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -6,2 +10,2 @@\n same\n---- body\n++++ body\n' +
        '--- a/a\n+++ b/a\n@@ -15,0 +20,2 @@\n+next\n+\n',
    };
    const hunks = tools.parseUnifiedDiffToHunks(diff);
    assert.equal(hunks.length, 2);
    assert.deepEqual(hunks[0], { oldStart: 6, oldLines: 2, newStart: 10, newLines: 2, lines: [' same', '---- body', '++++ body'] });
    assert.deepEqual(tools.unifiedDiffToDiffBlocks(diff), [
      { path: diff.path, oldText: 'same\n--- body\n', newText: 'same\n+++ body\n' },
      { path: diff.path, oldText: '', newText: 'next\n\n' },
    ]);
    assert.equal(tools.diffOpeningLine(diff), 10);
    assert.equal(tools.diffOpeningLine({ unifiedDiff: '@@ -1 +0,0 @@\n-old' }), null);

    // 3. Turn-tail compact 60px ChangedFiles card (NEVER auto-expanded DiffBlock!)
    const node = {
      kind: tools.EXT_TOOL_NODE_KIND,
      data: tools.mergeExternalToolState({
        name: 'edit_file', label: 'Edit', category: 'edit', target: diff.path, status: 'running', diffs: [diff],
      }, { data: { callId: 'call-demo', status: 'completed', sessionId: 'session-demo', isRemote: false } }),
    };
    const localOpened = [];
    const remoteOpened = [];
    const reviewOpened = [];
    const fileLinks = preview.createFileLinkInterceptor({ onOpenRemoteFile: (f) => remoteOpened.push(f) });
    const turnChanges = tools.createTurnChangesRegistry();
    const openFile = (...args) => localOpened.push(args);
    const openChangesReview = (coords, index) => reviewOpened.push({ coords, index });
    let current = new Map([['old', { ...node, data: { ...node.data, isRemote: true } }], ['change', node]]);
    let currentTurn = 5;
    const snapshot = {
      nodes: { values: () => [...current.values()], get: (id) => current.get(id) },
      locations: { getTurn(turn) { assert.equal(turn, currentTurn); return [...current.keys()].filter((id) => id !== 'old'); } },
    };
    const useSessions = (sel) => sel({ byId: { 'session-demo': { cwd: 'D:\\demo' } } });
    const tailProps = {
      turn: { turn: currentTurn }, sessionId: 'session-demo', openFile,
      useChat: (select) => select(snapshot), useSessions, fileLinks, turnChanges, openChangesReview,
    };
    const scroll = { closest: (selector) => selector === '[data-conversation-scroll]' ? scroll : null };
    const flow = { parentElement: scroll, closest: (selector) => selector === '[data-chat-flow]' ? flow : null };
    const marker = { closest: (selector) => selector === '[data-conversation-scroll]' ? scroll : null };
    const tail = render(tools.ExternalTurnTailView, { ...tailProps, sessionId: undefined });
    assert.equal(find(tail.view, 'span').props.hidden, true);
    find(tail.view, 'span').props.ref.current = marker;
    const release = tail.effects[0]();
    tail.effects[1](); // recordTurn

    // Single-file card: collapsed 60px card with HoverCard preview, ZERO inline DiffBlock!
    assert.equal(find(tail.view, primitives.DiffBlock), undefined, 'turnTail must NOT auto-expand inline DiffBlock');
    const card = flatten(tail.view).find((el) => el?.props?.className === 'dab-cf-card');
    assert.equal(card.props['data-single'], 'true');
    const hoverCard = find(tail.view, primitives.HoverCard);
    assert.equal(hoverCard.props.variant, 'preview');
    assert.equal(hoverCard.props.openDelayMs, 500);
    assert.equal(find(hoverCard.props.anchor, primitives.FileTypeIcon).props.path, 'D:/demo/a.ts');
    hoverCard.props.anchor.props.onClick();
    assert.deepEqual(reviewOpened, [{ coords: { sessionId: 'session-demo', turn: 5 }, index: 0 }]);

    // Multi-file card (> 4 files): shows 4 rows collapsed + toggle expands to all 5
    for (let i = 1; i <= 4; i++) {
      current.set('f' + i, { ...node, data: { ...node.data, callId: 'c' + i, diffs: [{ ...diff, path: `D:/demo/f${i}.ts` }] } });
    }
    const multiState = [];
    const multiView = render(tools.ExternalTurnTailView, tailProps, multiState).view;
    assert.equal(flatten(multiView).filter((el) => el?.props?.className === 'dab-cf-row').length, 4);
    const foldBtn = flatten(multiView).find((el) => el?.props?.className === 'dab-cf-toggle');
    assert.equal(foldBtn.props['aria-expanded'], false);
    foldBtn.props.onClick();
    const expandedMulti = render(tools.ExternalTurnTailView, tailProps, multiState).view;
    assert.equal(flatten(expandedMulti).filter((el) => el?.props?.className === 'dab-cf-row').length, 5);
    flatten(expandedMulti).filter((el) => el?.props?.className === 'dab-cf-row')[2].props.onClick();
    assert.deepEqual(reviewOpened.at(-1), { coords: { sessionId: 'session-demo', turn: 5 }, index: 2 });

    // Hidden when native deliverables.changes exists
    const hidden = render(tools.ExternalTurnTailView, {
      ...tailProps, turn: { turn: currentTurn, data: new Map([['deliverables', { changes: { seq: 1 } }]]) },
    }).view;
    assert.equal(hidden.type, 'span');
    assert.equal(hidden.props.hidden, true);

    // 4. Right Sidebar ExternalChangesReviewTab (Menu + Split/Unified + Wrap + Open whole file)
    const reviewStoreSpec = tools.createReviewStore();
    const reviewStoreState = reviewStoreSpec.init();
    const reviewActions = Object.fromEntries(
      Object.entries(reviewStoreSpec.actions).map(([name, fn]) => [name, (...args) => fn(reviewStoreState, ...args)])
    );
    const openedResources = [];
    const reviewTabProps = {
      sessionId: 'session-demo',
      useSessions,
      useStore: (sel) => sel(reviewStoreState),
      actions: reviewActions,
      useTurnChanges: (sel) => sel(turnChanges.state.getSnapshot()),
      useTabInfo: () => ({
        tab: {
          id: 'tab-review-1',
          title: 'Review',
          contentId: tools.changesReviewAddress({ sessionId: 'session-demo', turn: 5 }),
          navigation: { revision: 1, params: { index: 0 } },
          signal: new AbortController().signal,
          actions: { openResource: (addr, opts) => openedResources.push({ addr, opts }) },
        },
      }),
    };
    const revState = [];
    const revFirst = render(tools.ExternalChangesReviewTab, reviewTabProps, revState);
    for (const eff of revFirst.effects) eff?.();
    const revRendered = render(tools.ExternalChangesReviewTab, reviewTabProps, revState).view;
    assert.ok(find(revRendered, primitives.Menu), 'ReviewTab uses native Menu for file switcher');
    const splitBtn = flatten(revRendered).find((el) => el?.props?.['data-review-tool'] === 'split');
    const wrapBtn = flatten(revRendered).find((el) => el?.props?.['data-review-tool'] === 'wrap');
    const openWholeBtn = flatten(revRendered).find((el) => el?.props?.['data-review-tool'] === 'open-file');
    assert.equal(splitBtn.props['aria-pressed'], true);
    splitBtn.props.onClick();
    assert.equal(reviewStoreState.byTab['tab-review-1'].split, false);
    wrapBtn.props.onClick();
    assert.equal(reviewStoreState.byTab['tab-review-1'].wrap, true);
    openWholeBtn.props.onClick();
    assert.deepEqual(openedResources[0], {
      addr: 'dsh-resource://file/session/session-demo/a.ts',
      opts: { params: { line: 10 } },
    });

    // 5. Unapplied edits excluded from turnTail; DisclosureRow ExternalToolNodeView renders DiffBlock/TerminalBlock/ReadBlock cleanly
    currentTurn = 6;
    current = new Map();
    const unapplied = [
      { status: 'running', exitCode: null },
      { status: 'failed', exitCode: null },
      { status: 'completed', exitCode: 1 },
    ].map((st, i) => ({
      ...node, data: { ...node.data, ...st, callId: 'unapplied-' + i, diffs: [{ ...diff, added: 8, removed: 5 }] },
    }));
    for (const edit of unapplied) {
      current.set(edit.data.callId, edit);
      const row = render(tools.ExternalToolNodeView, {
        node: edit, cwd: 'D:\\demo', openFile, fileLinks, useDisclosure: () => ({ expanded: true, toggle() {} }),
      }).view;
      assert.equal(find(row, primitives.DisclosureRow).props.open, true);
      assert.equal(find(row, primitives.DiffBlock).props.maxLines, 9);
      assert.equal(find(row, 'DiffFileHeader'), undefined, 'ToolRow must NOT stack duplicate DiffFileHeader above DiffBlock');
    }
    assert.equal(render(tools.ExternalTurnTailView, { ...tailProps, turn: 6 }).view.type, 'span');
    current.set('retry', { ...node, data: { ...node.data, exitCode: 0 } });
    assert.ok(flatten(render(tools.ExternalTurnTailView, { ...tailProps, turn: 6 }).view).some((el) => el?.props?.className === 'dab-cf-card'));

    // Command row renders TerminalBlock + Tag exit badge; Read row renders ReadBlock
    const cmdRow = render(tools.ExternalToolNodeView, {
      node: { kind: tools.EXT_TOOL_NODE_KIND, data: { callId: 'cmd-1', category: 'command', name: 'run_command', target: 'npm test', input: 'npm test', output: 'fail', status: 'failed', exitCode: 2 } },
      openFile, fileLinks, useDisclosure: () => ({ expanded: true, toggle() {} }),
    }).view;
    assert.equal(find(cmdRow, primitives.TerminalBlock).props.exitCode, 2);
    assert.ok(find(cmdRow, primitives.Tag));
    const readRow = render(tools.ExternalToolNodeView, {
      node: { kind: tools.EXT_TOOL_NODE_KIND, data: { callId: 'read-1', category: 'read', name: 'read_file', target: 'D:/demo/a.ts', output: '1: hello\n2: world', status: 'completed' } },
      cwd: 'D:\\demo', openFile, fileLinks, useDisclosure: () => ({ expanded: true, toggle() {} }),
    }).view;
    assert.deepEqual(find(readRow, primitives.ReadBlock).props.lines, [{ number: 1, text: 'hello' }, { number: 2, text: 'world' }]);

    const resultRow = (data, props) => find(render(tools.ExternalToolNodeView, {
      node: { data: { status: 'completed', ...data } },
      useDisclosure: () => ({ expanded: true, toggle() { assert.fail('Accessory must not toggle the row'); } }),
      ...props,
    }).view, primitives.DisclosureRow).props;
    const childOpens = [];
    const openSubagent = (info) => childOpens.push(info);
    let stopped = 0;
    const clickChild = (button) => button.props.onClick({ stopPropagation: () => stopped++ });
    const spawn = resultRow({
      name: 'dsh_spawn_subagent', sessionId: 'saved-parent',
      input: JSON.stringify({ name: 'Input name', target: 'codex' }),
      output: JSON.stringify({ ok: true, childId: 'child-1', label: 'Review', model: 'gpt-5', status: 'running', delivery: 'parent', autoNotify: true }),
    }, { sessionId: 'live-parent', openSubagent });
    assert.equal(spawn.headerAccessory.type, primitives.Button);
    assert.equal(spawn.headerAccessory.props.className, 'dab-tool-subagent-btn');
    assert.equal(spawn.headerAccessory.props.children, 'tool.openSubagent');
    clickChild(spawn.headerAccessory);
    const summaryNode = find(spawn.children, 'SubagentSummary');
    assert.equal(summaryNode.props.action, null, 'single subagent uses headerAccessory without duplicate body button');
    const summary = summaryNode.type(summaryNode.props);
    const summaryText = JSON.stringify(summary);
    for (const value of ['Review', 'codex / gpt-5', 'tool.statusRunning', 'tool.subagent.delivery.parent', 'tool.subagent.autoNotify']) {
      assert.ok(summaryText.includes(value), value);
    }
    assert.doesNotMatch(summaryText, /"ok"|Input name|dab-tool-io-card/);
    const stylesSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'modules', 'styles.cjs'), 'utf8');
    assert.match(stylesSrc, /\.dab-tool-subagent-btn\s*\{[^}]*white-space:\s*nowrap[^}]*\}/s);
    assert.match(stylesSrc, /\.dab-tool-subagent-btn\s*\{[^}]*flex:\s*none[^}]*\}/s);
    const message = resultRow({
      name: 'dsh_send_subagent_message', sessionId: 'saved-parent',
      input: JSON.stringify({ child_id: 'child-2', name: 'Follow-up' }), output: 'Message sent',
    }, { openSubagent });
    clickChild(message.headerAccessory);
    assert.equal(find(message.children, 'SubagentSummary').props.entry.output, 'Message sent');
    const wait = resultRow({
      name: 'dsh_wait_subagent',
      output: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({
        autoNotify: true, results: [
          { childId: 'child-1', status: 'running' },
          { childId: 'child-2', status: 'completed', output: 'Review complete' },
        ],
      }) }] }),
    }, { sessionId: 'live-parent', openSubagent });
    assert.equal(wait.headerAccessory, null);
    assert.deepEqual(wait.children.props.children.map(({ props }) => props.entry.autoNotify), [true, undefined]);
    clickChild(wait.children.props.children[1].props.action);
    assert.deepEqual(childOpens, [
      { parentSessionId: 'live-parent', childId: 'child-1' },
      { parentSessionId: 'saved-parent', childId: 'child-2' },
      { parentSessionId: 'live-parent', childId: 'child-2' },
    ]);
    assert.equal(stopped, 3);
    const failedChild = resultRow({ name: 'dsh_spawn_subagent', status: 'failed', output: JSON.stringify({
      isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'Unavailable' }) }],
    }) });
    assert.equal(find(failedChild.children, 'SubagentSummary').props.entry.error, 'Unavailable');
    assert.equal(failedChild.headerAccessory, null);

    const search = (category, output) => find(resultRow({ category, output }).children, primitives.SearchBlock).props;
    const paths = search('glob', 'src/main.js\r\nC:\\work\\with spaces.js\r\n');
    assert.deepEqual([paths.kind, paths.paths, paths.total, paths.truncated], ['paths', ['src/main.js', 'C:\\work\\with spaces.js'], 2, false]);
    const capped = search('search', JSON.stringify({ paths: ['Makefile'], total: 4, truncated: true }));
    assert.equal(capped.labels.pathsSummary(1, capped.total, capped.truncated), 'tool.search.pathsTruncated:1:4');
    const matches = search('search', 'C:\\work\\a.js:7:  const x = "a:1";\nsrc/b.js:3\nC:\\work\\a.js:9:another');
    assert.deepEqual([matches.kind, matches.total, matches.files], ['matches', 3, [
      { path: 'C:\\work\\a.js', matches: [{ lineNumber: 7, line: '  const x = "a:1";' }, { lineNumber: 9, line: 'another' }] },
      { path: 'src/b.js', matches: [{ lineNumber: 3, line: '' }] },
    ]]);
    assert.equal(matches.labels.matchesSummary(3, 3, 2, false), 'tool.search.matches:3:3:2');
    const web = (output) => find(resultRow({ category: 'web', output }).children, primitives.WebBlock).props;
    const sources = [{ url: 'https://example.com', title: 'Example', snippet: 'Source snippet' }];
    const webSearch = web(JSON.stringify({ sources, answer: '**Answer**', truncated: true }));
    assert.deepEqual([webSearch.kind, webSearch.sources, webSearch.answer, webSearch.truncated], ['search', sources, '**Answer**', true]);
    assert.deepEqual(webSearch.labels.markdown, { code: { copyLabel: 'common.copy', copiedLabel: 'common.copied' }, footnotes: 'tool.web.footnotes' });
    const fetch = web({ url: 'https://example.com/page', statusCode: 200, truncated: false });
    assert.deepEqual([fetch.kind, fetch.url, fetch.statusCode, fetch.truncated], ['fetch', 'https://example.com/page', 200, false]);
    for (const data of [
      { category: 'glob', output: 'Still indexing.' },
      { category: 'search', output: 'src/b.js:3\nUnrecognized summary' },
      { category: 'search', output: 'src/b.js:3', error: 'Search failed' },
      { category: 'web', output: 'Plain fetched page' },
      { category: 'web', output: JSON.stringify({ sources: [{ title: 'No URL' }] }) },
      { category: 'web', output: JSON.stringify({ sources }), status: 'failed' },
      { name: 'dsh_spawn_subagent', output: 'Unexpected text' },
    ]) {
      const fallback = resultRow(data).children;
      assert.ok(flatten(fallback).some(({ props }) => props.className === 'dab-tool-io-card'), data.output);
      assert.equal(find(fallback, primitives.SearchBlock) || find(fallback, primitives.WebBlock), undefined);
    }

    // 6. Scoped file:// click interceptor routes SSH -> Right Sidebar RemoteFileTab, Local -> native openFile
    function click(href, anchorScope, { textTarget, ...modifiers } = {}) {
      let prevented = 0;
      let stopped = 0;
      const anchor = {
        nodeType: 1,
        getAttribute: () => href,
        closest: (selector) => (selector === 'a[href]' ? anchor : (selector === '[data-chat-flow]' ? anchorScope : null)),
      };
      const target = textTarget ? { nodeType: 3, parentElement: anchor } : anchor;
      fileLinks.onClick({ button: 0, ...modifiers, target, preventDefault: () => prevented++, stopPropagation: () => stopped++ });
      return [prevented, stopped];
    }
    assert.deepEqual(click('file:///workspace/demo/a.ts#L10C2-L12C1', flow, { textTarget: true }), [1, 1]);
    assert.deepEqual(click('https://example.test', flow), [0, 0]);
    assert.deepEqual(remoteOpened[0], {
      path: '/workspace/demo/a.ts', lineStart: 10, lineEnd: 12, sessionId: 'session-demo', isRemote: true,
    });
    release();
    const releaseLocal = fileLinks.track(marker, { sessionId: 'session-demo', isRemote: false, openFile });
    assert.deepEqual(click('file:///d:/demo/historical.ts#L2C1', flow), [1, 1]);
    assert.deepEqual(localOpened.at(-1), ['D:/demo/historical.ts', { line: 2 }]);
    for (const modifier of [{ button: 1 }, { metaKey: true }, { ctrlKey: true }, { altKey: true }]) {
      assert.deepEqual(click('file:///d:/demo/historical.ts#L10', flow, modifier), [0, 0]);
    }
    assert.deepEqual(click('file:///D:/demo/outside-chat.ts', null), [0, 0]);
    releaseLocal();

    // 7. Right Sidebar RemoteFileTab & RemoteFileTabTitle
    const remoteTitle = render(preview.RemoteFileTabTitle, {
      useTabInfo: () => ({ tab: { title: 'a.ts' } }),
    }).view;
    assert.equal(find(remoteTitle, primitives.FileTypeIcon).props.path, 'a.ts');

    const remoteTabCtrl = new AbortController();
    let boundRefresh = null;
    const remoteTabProps = {
      useTabInfo: () => ({
        tab: {
          id: 'tab-rf-1',
          title: 'a.ts',
          contentId: preview.remoteFileAddress('session-demo', '/workspace/demo/a.ts'),
          navigation: { revision: 1, params: { line: 10 } },
          signal: remoteTabCtrl.signal,
          actions: { bindCommands: (cmds) => { boundRefresh = cmds.refresh; return () => {}; } },
        },
      }),
    };
    const fileContent = Array.from({ length: 20 }, (_, i) => 'Line ' + (i + 1)).join('\n') + '\n';
    reply = { ok: true, content: fileContent, firstLine: 1, totalLines: 20, path: '/workspace/demo/a.ts', hostLabel: 'remote-box', truncated: true };
    const rfileState = [];
    const rfileLoading = render(preview.RemoteFileTab, remoteTabProps, rfileState);
    assert.ok(flatten(rfileLoading.view).some(({ props }) => props?.children === 'preview.loading'));
    const rfileCleanups = rfileLoading.effects.map((eff) => eff?.());
    assert.equal(typeof boundRefresh, 'function');
    await new Promise(setImmediate);
    const rfileReady = render(preview.RemoteFileTab, remoteTabProps, rfileState).view;
    assert.equal(find(rfileReady, primitives.PathLabel).props.path, '/workspace/demo/a.ts');
    assert.equal(flatten(rfileReady).filter((el) => el?.props?.['data-line-number']).length, 20);
    assert.ok(flatten(rfileReady).some(({ props }) => props?.children === 'preview.truncated'));
    assert.deepEqual(requests.at(-1).body, { sessionId: 'session-demo', path: '/workspace/demo/a.ts', lineStart: 10 });
    assert.equal(requests.at(-1).endpoint, 'files/read');
    for (const c of rfileCleanups) c?.();
    assert.equal(requests.at(-1).signal.aborted, true);

    for (const [next, error, notice] of [
      [{ ok: true, binary: true }, null, 'preview.binary'],
      [{ ok: true, content: '' }, null, 'preview.empty'],
      [{ ok: true, content: 'line one', firstLine: 1, totalLines: 1 }, null, 'preview.lineUnavailable:10'],
      [null, 'fixture error', 'fixture error'],
    ]) {
      reply = next;
      failure = error;
      const store = [];
      const cleanups = render(preview.RemoteFileTab, remoteTabProps, store).effects.map((eff) => eff?.());
      await new Promise(setImmediate);
      assert.ok(flatten(render(preview.RemoteFileTab, remoteTabProps, store).view).some(({ props }) => props?.children === notice));
      for (const c of cleanups) c?.();
    }
  });

  await test('Desktop local directory browsing, mkdir, crumbs, host platform persistence, and monochrome SVG icons', async () => {
    const browseRoot = path.join(tmpRoot, 'local-browse');
    fs.mkdirSync(path.join(browseRoot, 'alpha'), { recursive: true });
    fs.mkdirSync(path.join(browseRoot, 'Beta'), { recursive: true });
    fs.mkdirSync(path.join(browseRoot, '.hidden-dir'), { recursive: true });
    fs.writeFileSync(path.join(browseRoot, 'plain.txt'), 'hi', 'utf8');

    const runner = new HostRunner({ logger: { info() {}, warn() {}, error() {} } });
    const visList = runner.listLocalDirectories({ localPath: browseRoot, showHidden: false });
    assert.equal(visList.ok, true);
    assert.equal(visList.isVirtualRoot, false);
    assert.deepEqual(visList.entries.map((e) => e.name), ['alpha', 'Beta']);
    assert.ok(visList.platform.startsWith(`${process.platform}/`));
    assert.ok(Array.isArray(visList.crumbs) && visList.crumbs.length >= 2);

    const allList = runner.listLocalDirectories({ localPath: browseRoot, showHidden: true });
    assert.equal(allList.ok, true);
    assert.equal(allList.entries.find((e) => e.name === '.hidden-dir')?.hidden, true);
    assert.equal(allList.entries.find((e) => e.name === 'alpha')?.hidden, false);

    // Local mkdir + validation
    const mkOk = runner.createLocalDirectory({ parentPath: browseRoot, name: 'gamma' });
    assert.equal(mkOk.ok, true);
    assert.equal(fs.existsSync(path.join(browseRoot, 'gamma')), true);
    const mkBad = runner.createLocalDirectory({ parentPath: browseRoot, name: '../escape' });
    assert.equal(mkBad.ok, false);
    const mkDup = runner.createLocalDirectory({ parentPath: browseRoot, name: 'gamma' });
    assert.equal(mkDup.ok, false);

    // Cross-platform crumbs helper
    const winCrumbs = buildLocalCrumbs('D:\\projects\\demo', 'win32');
    assert.deepEqual(winCrumbs.map((c) => c.name), ['此电脑', 'D:', 'projects', 'demo']);
    assert.equal(winCrumbs[0].path, WINDOWS_DRIVES_VIRTUAL_ROOT);
    const posixCrumbs = buildLocalCrumbs('/srv/work/demo', 'linux');
    assert.deepEqual(posixCrumbs.map((c) => c.name), ['/', 'srv', 'work', 'demo']);

    if (process.platform === 'win32') {
      const drivesRes = runner.listLocalDirectories({ localPath: WINDOWS_DRIVES_VIRTUAL_ROOT });
      assert.equal(drivesRes.ok, true);
      assert.equal(drivesRes.isVirtualRoot, true);
      assert.ok(drivesRes.entries.length >= 1);
      assert.equal(drivesRes.entries[0].isDrive, true);
    }

    // Store platform persistence & preservation across edits
    const storeDir = path.join(tmpRoot, 'store-platform');
    const store = new BridgeStore({ dataDir: storeDir });
    const sshHost = store.upsertHost({ name: 'Build Node', sshTarget: 'build-node' });
    assert.equal(store.updateHostPlatform(sshHost.id, 'Linux/x86_64'), true);
    assert.equal(store.updateHostPlatform(sshHost.id, 'unknown/unknown'), false);
    // Editing host without specifying platform keeps detected platform intact
    store.upsertHost({ id: sshHost.id, name: 'Build Node 2', sshTarget: 'build-node' });
    const reloaded = new BridgeStore({ dataDir: storeDir });
    assert.equal(reloaded.getHost(sshHost.id)?.platform, 'Linux/x86_64');

    // Client UI bundle has zero colored emoji in host tabs/folders and supports Desktop fallback
    const uiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'settings-ui.js'), 'utf8');
    assert.equal(/[💻🖥️📁✅❌📋🔧⏳]/u.test(uiSrc), false, 'settings-ui.js should use monochrome SVGs instead of colored emojis');
    assert.match(uiSrc, /__DSH_DIRECTORY_PICKER__/);
    assert.match(uiSrc, /hosts\/mkdir/);
    assert.match(uiSrc, /data-os-icon/);
    assert.match(uiSrc, /ext-tool-call/);
    assert.match(uiSrc, /conversation\.chat\.node/);
  });

  await test('v1.5 (P2-1): Modular client bundle is fresh, loads cleanly via window.__ModuleLoader__, and retires legacy /btw sidebar', async () => {
    // 1. Freshness check: src/client/settings-ui.js must match src/client/modules/*.cjs byte-for-byte
    const check = runBuildClient({ checkOnly: true });
    assert.equal(check.ok, true, 'src/client/settings-ui.js is out of date with src/client/modules/*.cjs');
    assert.equal(check.outOfDate, false);
    assert.equal(fs.existsSync(path.join(REPO_ROOT, 'src', 'btw-store.js')), false);

    // 2. Execute the actual generated bundle inside a mock window.__ModuleLoader__ harness
    const bundleCode = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'settings-ui.js'), 'utf8');
    let loadedMod = null;
    const mockWindow = {
      __ModuleLoader__: {
        load(spec) {
          loadedMod = spec;
        },
      },
    };
    const captureListeners = new Set();
    const mockDocument = {
      addEventListener(type, listener, capture) {
        assert.equal(type, 'click');
        assert.equal(capture, true);
        captureListeners.add(listener);
      },
      removeEventListener(type, listener, capture) {
        assert.equal(type, 'click');
        assert.equal(capture, true);
        captureListeners.delete(listener);
      },
    };
    const runner = new Function('window', 'document', bundleCode);
    runner(mockWindow, mockDocument);
    const pkgName = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).name;
    assert.equal(loadedMod?.id, pkgName, 'Client bundle __ModuleLoader__ id must match package.json name');
    assert.equal(typeof loadedMod?.factory, 'function');

    const mockReact = {
      Fragment: Symbol('Fragment'),
      useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
      useEffect: () => {},
      useCallback: (fn) => fn,
      useMemo: (fn) => fn(),
      useRef: (init) => ({ current: init }),
    };
    const mockJsx = {
      jsx: (type, props, key) => ({ type, props: props || {}, key }),
      jsxs: (type, props, key) => ({ type, props: props || {}, key }),
    };
    const mockPrimitives = new Proxy({
      languageForPath: () => 'typescript',
      useCodeHighlighter: () => () => undefined,
      useClipboardCopy: () => ({ copied: false, onCopy() {} }),
      writeClipboard: async () => true,
    }, {
      get(target, prop) {
        if (prop in target) return target[prop];
        return Symbol.for('mock-primitive:' + String(prop));
      },
    });
    const mockClientStore = {
      createSnapshotStore(init) {
        let value = init;
        const listeners = new Set();
        return {
          getSnapshot: () => value,
          subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
          set: (next) => { value = next; for (const fn of listeners) fn(); },
          update: (mutator) => {
            const draft = structuredClone(value);
            mutator(draft);
            value = draft;
            for (const fn of listeners) fn();
          },
        };
      },
      defineStore(spec) { return spec; },
    };
    const mockRequire = (id) => {
      if (id === 'react') return mockReact;
      if (id === 'react-dom') return { createPortal: (el) => el };
      if (id === 'react/jsx-runtime') return mockJsx;
      if (id === '@deepseek-ai/dsh-client-ui-primitives') return mockPrimitives;
      if (id === '@deepseek-ai/dsh-client-store') return mockClientStore;
      throw new Error(`Unexpected host require: ${id}`);
    };

    const exported = loadedMod.factory(mockRequire);
    assert.deepEqual(exported.inject, ['slots']);
    assert.equal(typeof exported.apply, 'function');

    const registeredSlots = [];
    const registeredTabs = [];
    const injectedDeps = [];
    const registeredConvEvents = [];
    let disposeCapture;
    const mockCtx = {
      slots: {
        inject(_name, cb) { return cb(); },
        register(meta, comp) {
          registeredSlots.push({ meta, comp });
          return () => {};
        },
      },
      inject(deps, cb) {
        injectedDeps.push([...deps]);
        if (deps.includes('uiConversation')) {
          cb({
            uiConversation: {
              events: {
                register(def) { registeredConvEvents.push(def); return () => {}; },
              },
            },
            effect(fn) { return fn(); },
          });
        } else if (deps.includes('uiWorkspace')) {
          cb({
            uiWorkspace: { listDirectory: async () => ({}), createDirectory: async () => ({}) },
            slots: mockCtx.slots,
            effect(fn) { return fn(); },
          });
        } else if (deps.includes('sessions')) {
          cb({
            sessions: { list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} } },
            slots: mockCtx.slots,
            effect(fn) { return fn(); },
          });
        } else if (deps.includes('sidebarRight')) {
          cb({
            sidebarRight: { openResource() {}, isExpanded: () => true },
            effect(fn) { return fn(); },
          });
        } else if (deps.includes('sidebarRightTabs')) {
          cb({
            sidebarRightTabs: { register(def) { registeredTabs.push(def); return () => {}; } },
            slots: mockCtx.slots,
            effect(fn) { return fn(); },
          });
        }
      },
      effect(callback, label) {
        if (label === 'dsh-agent-bridge: chat file links') disposeCapture = callback();
      },
    };

    exported.apply(mockCtx);
    const slotNames = registeredSlots.map((s) => s.meta.name);
    assert.equal(slotNames.includes('main'), false);
    assert.equal(slotNames.includes('sidebar.panellist'), false);
    assert.equal(slotNames.includes('shell.overlay'), false, 'SSH remote preview uses right-sidebar tab, not shell.overlay modal');
    assert.ok(slotNames.includes('settings.section'));
    assert.ok(slotNames.includes('settings.section.icon'));
    assert.ok(slotNames.includes('conversation.chat.node'));
    const tail = registeredSlots.find(({ meta }) => meta.name === 'conversation.chat.turnTail');
    const toolRow = registeredSlots.find(({ meta }) => meta.name === 'conversation.chat.node');
    assert.equal(tail.meta.id, 'dsh-multi-agent-turn-tail');
    assert.equal(tail.meta.order, 20);
    assert.equal(toolRow.meta.inject().fileLinks, tail.meta.inject().fileLinks);
    assert.ok(slotNames.includes('sidebar.workspaces.directoryFlow'));
    assert.ok(slotNames.includes('conversation.hero.workspace.directoryFlow'));
    assert.ok(slotNames.includes('workspace.picker.directoryFlow'));
    assert.ok(slotNames.includes('conversation.input.dock'));
    assert.equal(registeredConvEvents.length, 1);
    assert.deepEqual(Object.keys(registeredConvEvents[0].match), [EXTERNAL_TOOL_EVENT_TYPE]);
    assert.deepEqual([...captureListeners], [tail.meta.inject().fileLinks.onClick]);
    disposeCapture();
    assert.equal(captureListeners.size, 0);

    // Native right-sidebar tabs registered via public sidebarRightTabs + sidebar.right.pane.tab
    assert.deepEqual(
      registeredTabs.map((tab) => tab.id).sort(),
      ['dsh-multi-agent:changes-review', 'dsh-multi-agent:remote-file']
    );
    assert.deepEqual(
      registeredSlots.filter(({ meta }) => meta.name === 'sidebar.right.pane.tab').map(({ meta }) => meta.key).sort(),
      ['dsh-multi-agent:changes-review', 'dsh-multi-agent:remote-file']
    );
    assert.deepEqual(
      registeredSlots.filter(({ meta }) => meta.name === 'sidebar.right.pane.tab.title').map(({ meta }) => meta.key).sort(),
      ['dsh-multi-agent:changes-review', 'dsh-multi-agent:remote-file']
    );
    // Legacy self-built `/btw` sidebar & unused remote.workspaceFiles MUST NOT be registered
    assert.equal(injectedDeps.some((d) => d.includes('betterSidebar')), false);
    assert.equal(injectedDeps.some((d) => d.includes('remote.workspaceFiles')), false);
    assert.equal(injectedDeps.some((d) => d.length === 1 && d[0] === 'sidebarRight'), true);
    assert.equal(injectedDeps.some((d) => d.length === 1 && d[0] === 'sidebarRightTabs'), true);

    assert.doesNotMatch(bundleCode, /data-mounts-section/);
    assert.match(bundleCode, /open && ssh && h\(HostMountsInline/);
    assert.match(bundleCode, /data-host-mounts/);
    assert.match(bundleCode, /data-mount-reattach/);
    assert.match(bundleCode, /data-mount-remove/);
    assert.match(bundleCode, /data-host-migrate-remote-auth/);
    assert.equal(bundleCode.includes('BtwSidebarPanel'), false);
    assert.equal(bundleCode.includes('dsh-agent-bridge:btw-native'), false);
  });

  await test('v1.6 P2-A: Shared remote-browser.cjs deduplication across directory-modal and mounts-section', () => {
    assert.ok(CLIENT_MODULE_FILES.includes('remote-browser.cjs'));
    const dirModalSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'modules', 'directory-modal.cjs'), 'utf8');
    const mountsSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'modules', 'mounts-section.cjs'), 'utf8');
    assert.match(dirModalSrc, /require\(["']\.\/remote-browser\.cjs["']\)/);
    assert.match(mountsSrc, /require\(["']\.\/remote-browser\.cjs["']\)/);
    assert.equal(mountsSrc.includes('hosts/list-dirs'), false, 'mounts-section.cjs must delegate SSH dir listing to remote-browser.cjs');
    assert.equal(runBuildClient({ checkOnly: true }).ok, true);
  });

  await test('v1.6.1 P2-B: Native DSH ctx.locale bilingual i18n parity & modal/tool-row a11y polish', async () => {
    assert.ok(CLIENT_MODULE_FILES.includes('i18n.cjs'));
    const { createRequire } = await import('node:module');
    const cjsRequire = createRequire(import.meta.url);
    const prevLoad = globalThis.__ModuleLoader__;
    let i18nExports = null;
    try {
      // Load i18n.cjs directly with a minimal React stub (no React install needed in smoke test)
      const Module = cjsRequire('node:module');
      const origLoad = Module._load;
      Module._load = function (req, parent, isMain) {
        if (req === 'react') {
          return { useState: (v) => [v, () => {}], useEffect: () => {} };
        }
        return origLoad.call(this, req, parent, isMain);
      };
      try {
        const modPath = path.join(REPO_ROOT, 'src', 'client', 'modules', 'i18n.cjs');
        delete cjsRequire.cache[cjsRequire.resolve(modPath)];
        i18nExports = cjsRequire(modPath);
      } finally {
        Module._load = origLoad;
      }
    } finally {
      globalThis.__ModuleLoader__ = prevLoad;
    }

    const { I18N_NAMESPACE, ZH_DICT, EN_DICT, attachLocaleService, t } = i18nExports;
    const zhKeys = Object.keys(ZH_DICT).sort();
    const enKeys = Object.keys(EN_DICT).sort();
    assert.deepEqual(zhKeys, enKeys, 'ZH_DICT and EN_DICT must have 100% identical key sets');
    for (const k of zhKeys) {
      assert.ok(typeof ZH_DICT[k] === 'string' && ZH_DICT[k].length > 0, `Empty ZH_DICT key: ${k}`);
      assert.ok(typeof EN_DICT[k] === 'string' && EN_DICT[k].length > 0, `Empty EN_DICT key: ${k}`);
    }

    // Bind to a mock DSH native ctx.locale service and verify reactive zh <-> en switching + cleanup
    const registered = new Map();
    const listeners = new Set();
    let activeLocale = 'zh';
    const mockLocaleSvc = {
      register(ns, loc, dict) {
        registered.set(`${ns}:${loc}`, dict);
        return () => registered.delete(`${ns}:${loc}`);
      },
      getSnapshot: () => ({ active: activeLocale, revision: 1 }),
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      bind(ns) {
        return (key, params) => {
          const dict = registered.get(`${ns}:${activeLocale}`) || registered.get(`${ns}:en`) || {};
          let s = dict[key] ?? key;
          if (params) {
            for (const [pk, pv] of Object.entries(params)) s = s.split(`{${pk}}`).join(String(pv));
          }
          return s;
        };
      },
    };
    const disposeLocale = attachLocaleService(mockLocaleSvc);
    assert.ok(registered.has(`${I18N_NAMESPACE}:zh`));
    assert.ok(registered.has(`${I18N_NAMESPACE}:en`));
    assert.equal(t('nav.title'), '外部 Agent');
    assert.equal(t('mounts.count', { count: 3 }), '工作区（3）');

    activeLocale = 'en';
    for (const fn of listeners) fn();
    assert.equal(t('nav.title'), 'External Agents');
    assert.equal(t('mounts.count', { count: 3 }), 'Workspaces (3)');
    activeLocale = 'fr-FR';
    assert.equal(t('nav.title'), 'External Agents');

    disposeLocale();
    assert.equal(registered.size, 0, 'Locale disposer must unregister both dictionaries cleanly');
    assert.equal(listeners.size, 0, 'Locale disposer must unsubscribe cleanly');

    // Bundle a11y + native Modal/DisclosureRow + focus-visible + zero emoji checks
    const uiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'settings-ui.js'), 'utf8');
    assert.match(uiSrc, /data-modal-autofocus/);
    assert.match(uiSrc, /role:\s*['"]tablist['"]/);
    assert.match(uiSrc, /role:\s*['"]tab['"]/);
    assert.match(uiSrc, /'aria-selected'/);
    assert.match(uiSrc, /'aria-expanded'/);
    assert.match(uiSrc, /'aria-describedby'/);
    assert.match(uiSrc, /'aria-pressed'/);
    assert.match(uiSrc, /DisclosureRow/);
    assert.match(uiSrc, /Modal/);
    assert.match(uiSrc, /'aria-live':\s*'polite'/);
    assert.match(uiSrc, /:focus-visible/);
    assert.equal(/[💻🖥️📁✅❌📋🔧⏳]/u.test(uiSrc), false);
    assert.equal(runBuildClient({ checkOnly: true }).ok, true);
  });

  await test('Batch 1: Sidebar preference saves and disposes slots live, tool rows localize history, and unload restores focus and cancels pending opens', async () => {
    const bundle = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'settings-ui.js'), 'utf8');
    const registered = new Map();
    const effects = [];
    const schedules = new Map();
    const intervals = new Map();
    const sidebarListeners = new Set();
    const styleNodes = new Set();
    const saveRequests = [];
    const saveGates = [];
    const deferSave = () => {
      let finish;
      saveGates.push(new Promise((resolve) => { finish = resolve; }));
      return finish;
    };
    let stateReads = 0;
    let stateReadError;
    let reclaimError;
    const probes = [];
    const opened = [];
    let childReady = false;
    let toolInjection;
    let stream;
    let plugin;
    let hookState;
    let locale = 'en';
    let onLocaleChange;
    const models = ['a', 'b', 'c', 'd'].map((id) => ({
      id, name: id, defaultEffort: 'low', efforts: [{ id: 'low' }, { id: 'high' }],
    }));
    const state = {
      ui: { showSidebarEntry: false },
      engines: {
        antigravity: { enabled: true },
        codex: { enabled: true, models, defaultModel: 'a', defaultEffort: 'low', hiddenModels: [] },
      },
      runtime: { restart: { supported: false } },
      hosts: [{ id: 'local', type: 'local', name: 'Local', lastProbes: {} }],
    };
    const fetchMock = async (url, init) => {
      if (url.endsWith('/settings')) {
        const body = JSON.parse(init.body);
        saveRequests.push(body);
        const error = await saveGates.shift();
        if (error) return { ok: false, json: async () => ({ error }) };
        Object.assign(state.ui, body.ui);
        Object.assign(state.subagents ??= {}, body.subagents);
        Object.assign(state.automation ??= {}, body.automation);
        for (const [id, patch] of Object.entries(body.engines || {})) Object.assign(state.engines[id], patch);
      } else if (url.endsWith('/runtime/reclaim')) {
        return reclaimError
          ? { ok: false, json: async () => ({ error: reclaimError }) }
          : { ok: true, json: async () => ({ ok: true }) };
      } else if (url.endsWith('/hosts/test')) {
        const { hostId, engine } = JSON.parse(init.body);
        probes.push({ hostId, engine });
        state.hosts[0].lastProbes[engine] = { ok: true };
      } else {
        assert.ok(url.endsWith('/state'), url);
        stateReads++;
        if (stateReadError) return { ok: false, json: async () => ({ error: stateReadError }) };
      }
      const data = structuredClone(state);
      return { ok: true, json: async () => ({ ok: true, state: data }) };
    };
    const fakeDocument = {
      createElement() {
        const style = { dataset: {}, remove: () => styleNodes.delete(style) };
        return style;
      },
      head: { appendChild: (element) => styleNodes.add(element) },
      activeElement: null,
      body: {},
    };
    const keyHandlers = new Set();
    const windowMock = {
      __ModuleLoader__: { load: (spec) => { plugin = spec; } },
      addEventListener: (type, fn) => { if (type === 'keydown') keyHandlers.add(fn); },
      removeEventListener: (type, fn) => { if (type === 'keydown') keyHandlers.delete(fn); },
    };
    const schedule = (list, fn) => {
      const id = Symbol('timer');
      list.set(id, fn);
      return id;
    };
    class FakeEventSource {
      constructor() { stream = this; }
      close() { this.closed = true; }
    }
    new Function('window', 'document', 'fetch', 'EventSource', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
      'navigator', bundle)(
      windowMock, fakeDocument, fetchMock, FakeEventSource, (fn) => schedule(schedules, fn), (id) => schedules.delete(id),
      (fn) => schedule(intervals, fn), (id) => intervals.delete(id), {},
    );

    const hook = (create) => {
      const index = hookState.index++;
      return hookState.values[index] ??= create();
    };
    const changed = (prev, next) => !prev || !next || prev.length !== next.length ||
      next.some((value, index) => !Object.is(value, prev[index]));
    const react = {
      Fragment: Symbol('Fragment'),
      useState(init) {
        const cell = hook(() => ({ value: typeof init === 'function' ? init() : init }));
        return [cell.value, (value) => { cell.value = typeof value === 'function' ? value(cell.value) : value; }];
      },
      useRef: (init) => hook(() => ({ current: init })),
      useMemo(fn, deps) {
        const cell = hook(() => ({}));
        if (changed(cell.deps, deps)) Object.assign(cell, { value: fn(), deps });
        return cell.value;
      },
      useCallback: (fn, deps) => react.useMemo(() => fn, deps),
      useEffect(fn, deps) {
        const cell = hook(() => ({}));
        if (changed(cell.deps, deps)) {
          cell.deps = deps;
          hookState.effects.push(() => {
            cell.dispose?.();
            cell.dispose = fn();
          });
        }
      },
    };
    const js = (type, props) => ({ type, props });
    const mockPrimitives = new Proxy({
      languageForPath: () => 'typescript',
      useCodeHighlighter: () => () => undefined,
      useClipboardCopy: () => ({ copied: false, onCopy() {} }),
      writeClipboard: async () => true,
    }, {
      get(target, prop) {
        if (prop in target) return target[prop];
        return Symbol.for('mock-primitive:' + String(prop));
      },
    });
    const mockClientStore = {
      createSnapshotStore(init) {
        let value = init;
        const listeners = new Set();
        return {
          getSnapshot: () => value,
          subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
          set: (next) => { value = next; for (const fn of listeners) fn(); },
          update: (mutator) => {
            const draft = structuredClone(value);
            mutator(draft);
            value = draft;
            for (const fn of listeners) fn();
          },
        };
      },
      defineStore(spec) { return spec; },
    };
    const client = plugin.factory((name) => {
      if (name === 'react') return react;
      if (name === 'react-dom') return { createPortal: (node) => node };
      if (name === 'react/jsx-runtime') return { jsx: js, jsxs: js };
      if (name === '@deepseek-ai/dsh-client-ui-primitives') return mockPrimitives;
      if (name === '@deepseek-ai/dsh-client-store') return mockClientStore;
      throw new Error('Unexpected host module ' + name);
    });
    const find = (node, match) => {
      if (!node?.props) return undefined;
      if (match(node)) return node;
      return [node.props.children].flat(Infinity).map((child) => find(child, match)).find(Boolean);
    };
    const mount = (component) => {
      const values = [];
      return {
        render(props) {
          const effects = [];
          hookState = { values, index: 0, effects };
          const output = component(props);
          hookState = null;
          for (const effect of effects) effect();
          return output;
        },
        dispose() {
          for (const cell of values) cell.dispose?.();
        },
      };
    };
    const flush = () => new Promise((resolve) => setImmediate(resolve));
    const dynamicScopes = [];
    let slotMode = 'sync';
    const mockCtx = {
      slots: {
        inject(name, fn) {
          if (slotMode === 'sync' || !['main', 'sidebar.panellist'].includes(name)) return fn();
          const scope = { name, disposed: 0, unregistered: 0, registrations: 0 };
          const unregister = () => {
            scope.unregistered++;
            registered.delete(name);
          };
          scope.fire = () => fn({
            slots: {
              register(meta, component) {
                assert.equal(meta.name, name);
                scope.registrations++;
                registered.set(name, component);
                return slotMode === 'shared' ? unregister : { dispose: unregister };
              },
            },
          });
          dynamicScopes.push(scope);
          if (slotMode === 'shared') {
            scope.fire();
            return unregister;
          }
          return { dispose: () => { scope.disposed++; } };
        },
        register(meta, component) {
          if (meta.name === 'conversation.chat.node') toolInjection = meta.inject();
          registered.set(meta.name, component);
          return () => registered.delete(meta.name);
        },
      },
      effect(fn) {
        effects.push(fn());
      },
      inject([name], fn) {
        const services = {
          locale: {
            getSnapshot: () => ({ active: locale }),
            subscribe: (listener) => { onLocaleChange = listener; },
          },
          sessions: {
            list: {
              getSnapshot: () => ({ byId: childReady ? { child: { projectionValues: { subagent: { label: '[BTW] Ready child' } } } } : {} }),
              subscribe(listener) {
                sidebarListeners.add(listener);
                return () => sidebarListeners.delete(listener);
              },
            },
            refreshSubagents: async () => {},
            refreshProjections: async () => {},
          },
          sidebarRight: { openResource: (address) => opened.push(address) },
          sidebarRightTabs: { register: () => () => {} },
          uiWorkspace: { listDirectory: async () => ({ path: '/workspace', entries: [] }) },
        };
        if (services[name]) fn({ ...mockCtx, [name]: services[name] });
      },
    };

    client.apply(mockCtx);
    await flush();
    assert.equal(registered.has('main'), false);
    assert.equal(registered.has('sidebar.panellist'), false);
    assert.equal(styleNodes.size, 1);

    const modal = registered.get('settings.section')();
    assert.equal(modal.props.variant, 'modal');
    const settings = mount(modal.type);
    settings.render(modal.props);
    await flush();
    let view = settings.render(modal.props);
    assert.equal(find(view, ({ type }) => type === 'h2'), undefined);
    stateReadError = 'Test network failure';
    const refresh = find(view, ({ type, props }) => type === mockPrimitives.Button && props.children === 'Refresh');
    await refresh.props.onClick();
    assert.equal(find(settings.render(modal.props), ({ props }) => props.role === 'alert').props.children[0],
      'Refresh failed: Test network failure');
    stateReadError = null;
    const rawControl = ({ type }) => type === 'select' || type === 'details';
    const disclosure = (tree) => find(tree, ({ props }) => props.className === 'dab-settings-disclosure');
    const getAdvanced = (tree) => find(tree, ({ props }) => props['data-advanced-settings']);
    assert.equal(find(view, rawControl), undefined);
    assert.equal(disclosure(getAdvanced(view)).props['aria-expanded'], false);
    assert.equal(find(getAdvanced(view), ({ props }) => props.hidden).props.hidden, true);
    disclosure(getAdvanced(view)).props.onClick();
    view = settings.render(modal.props);
    const advanced = getAdvanced(view);
    assert.equal(disclosure(advanced).props['aria-expanded'], true);
    assert.equal(find(advanced, ({ props }) => props.className === 'dab-card dab-list').props.hidden, false);
    const maintenance = find(advanced, ({ type }) => type?.name === 'Maintenance');
    const maintenanceView = mount(maintenance.type);
    const restartButton = ({ props }) => props['data-host-restart-btn'];
    assert.equal(find(maintenanceView.render(maintenance.props), restartButton), undefined);
    const supported = { ...state, runtime: { restart: { supported: true } } };
    assert.ok(find(maintenanceView.render({ ...maintenance.props, state: supported }), restartButton));
    maintenanceView.dispose();
    assert.deepEqual(probes, [
      { hostId: 'local', engine: 'antigravity' },
      { hostId: 'local', engine: 'codex' },
    ]);
    const sidebarSwitch = (tree) => find(tree, ({ props }) => props.label === 'Show shortcut in the left sidebar');
    const headerStatus = (tree) => find(tree, ({ props }) => props.role === 'status' && props.className === 'dab-muted').props.children;
    const sidebarPresent = () => registered.has('main') && registered.has('sidebar.panellist');
    const finishFirst = deferSave();
    const finishSecond = deferSave();
    assert.equal(sidebarSwitch(view).props.checked, false);
    sidebarSwitch(view).props.onChange(true);
    assert.equal(sidebarPresent(), true, 'sidebar should update before the POST responds');
    await flush();
    assert.deepEqual(saveRequests, [{ ui: { showSidebarEntry: true } }]);
    const mainView = registered.get('main')();
    const page = find(mainView.type(mainView.props), ({ type }) => type === modal.type);
    assert.equal(page.props.variant, 'page');
    const enabled = settings.render(modal.props);
    assert.equal(sidebarSwitch(enabled).props.checked, true);
    assert.equal(headerStatus(enabled), 'Saving…');
    const toggle = mount(sidebarSwitch(enabled).type);
    const sw = find(toggle.render(sidebarSwitch(enabled).props), ({ type }) => type === mockPrimitives.Switch);
    assert.equal(Boolean(sw.props.disabled), false);
    sw.props.onChange(false);
    toggle.dispose();

    const codexSettings = () => find(settings.render(modal.props), ({ props }) => props.id === 'codex');
    const codex = mount(codexSettings().type);
    const renderEngine = () => codex.render(codexSettings().props);
    find(renderEngine(), ({ props }) => props['aria-expanded'] === false).props.onClick();
    const expanded = renderEngine();
    const chip = (tree, id) => find(tree, ({ type, props }) => type === mockPrimitives.Pill &&
      props['aria-pressed'] !== undefined && props.children[1] === id);
    assert.equal(chip(expanded, 'b').props.disabled, false);
    chip(expanded, 'b').props.onClick();
    chip(expanded, 'c').props.onClick();
    assert.equal(find(expanded, rawControl), undefined);
    const selector = (tree, label) => find(tree, ({ type, props }) => type?.name === 'NativeMenuSelect' && props.label.includes(label));
    const model = (tree) => selector(tree, 'model');
    const effort = (tree) => selector(tree, 'effort');
    const modelView = mount(model(renderEngine()).type);
    const effortView = mount(effort(renderEngine()).type);
    const renderSelect = (mounted, node) => {
      const menu = mounted.render(node.props);
      assert.equal(menu.type, mockPrimitives.Menu);
      assert.deepEqual([menu.props.portal, menu.props.align, menu.props.dense], [true, 'end', true]);
      assert.equal(menu.props.anchor.type, 'button');
      assert.equal(menu.props.anchor.props['aria-label'], node.props.label);
      return menu.props;
    };
    const modelMenu = () => renderSelect(modelView, model(renderEngine()));
    const effortMenu = () => renderSelect(effortView, effort(renderEngine()));
    assert.equal(modelMenu().anchor.props.disabled, false);
    assert.equal(effortMenu().anchor.props.disabled, false);
    modelMenu().anchor.props.onClick();
    assert.equal(modelMenu().open, true);
    modelMenu().onClose();
    assert.equal(modelMenu().open, false);
    modelMenu().anchor.props.onClick();
    modelMenu().onSelect('d');
    assert.equal(modelMenu().open, false);
    effortMenu().anchor.props.onClick();
    effortMenu().onSelect('high');
    find(settings.render(modal.props), ({ props }) => props['data-subagent-bridge-card']).props.children.props.onChange(false);
    const automationToggle = find(settings.render(modal.props), ({ props }) => props['data-automation-bridge-card']).props.children;
    assert.equal(automationToggle.props.checked, false);
    automationToggle.props.onChange(true);
    await flush();
    assert.equal(saveRequests.length, 1, 'pending changes must wait for the active write');
    finishFirst();
    await flush();
    assert.deepEqual(saveRequests, [
      { ui: { showSidebarEntry: true } },
      {
        ui: { showSidebarEntry: false },
        engines: { codex: { hiddenModels: ['b', 'c'], defaultModel: 'd', defaultEffort: 'high' } },
        subagents: { enabled: false },
        automation: { enabled: true },
      },
    ]);
    assert.equal(sidebarSwitch(settings.render(modal.props)).props.checked, false);
    assert.equal(effortMenu().selectedId, 'high', 'intermediate response must preserve pending changes');
    assert.equal(modelMenu().selectedId, 'd');
    assert.equal(chip(renderEngine(), 'c').props['aria-pressed'], false);
    assert.equal(headerStatus(settings.render(modal.props)), 'Saving…');
    assert.equal(registered.has('main'), false);
    assert.equal(registered.has('sidebar.panellist'), false);
    finishSecond();
    await flush();
    assert.equal(headerStatus(settings.render(modal.props)), 'Saved');
    assert.deepEqual(state.engines.codex.hiddenModels, ['b', 'c']);
    assert.equal(state.engines.codex.defaultModel, 'd');
    assert.equal(state.engines.codex.defaultEffort, 'high');
    assert.equal(state.ui.showSidebarEntry, false);
    assert.equal(state.subagents.enabled, false);
    assert.equal(state.automation.enabled, true);
    modelView.dispose();
    effortView.dispose();
    codex.dispose();

    const finishFailed = deferSave();
    let readsBefore = stateReads;
    sidebarSwitch(settings.render(modal.props)).props.onChange(true);
    assert.equal(sidebarPresent(), true);
    await flush();
    finishFailed('Settings save failed');
    await flush();
    const failedSave = settings.render(modal.props);
    assert.equal(find(failedSave, ({ props }) => props.role === 'alert').props.children[0], 'Settings save failed');
    assert.equal(headerStatus(failedSave), '');
    assert.equal(stateReads, readsBefore + 1);
    assert.equal(sidebarPresent(), false);
    assert.equal(sidebarSwitch(failedSave).props.checked, false);

    reclaimError = 'Reclaim failed';
    readsBefore = stateReads;
    const reclaimView = mount(maintenance.type);
    const reclaim = () => {
      const node = find(settings.render(modal.props), ({ type }) => type === maintenance.type);
      return find(reclaimView.render(node.props), ({ props }) => props.children === 'Release idle processes').props.onClick();
    };
    assert.equal(await reclaim(), false);
    const failedAction = settings.render(modal.props);
    assert.equal(find(failedAction, ({ props }) => props.role === 'alert').props.children[0], reclaimError);
    assert.equal(headerStatus(failedAction), '');
    assert.equal(stateReads, readsBefore);
    state.ui.showSidebarEntry = true;
    reclaimError = undefined;
    await reclaim();
    assert.equal(headerStatus(settings.render(modal.props)), '', 'successful actions without state reload silently');
    await flush();
    assert.equal(stateReads, readsBefore + 1);
    assert.equal(sidebarPresent(), true);
    state.ui.showSidebarEntry = false;
    await find(settings.render(modal.props), ({ type, props }) => type === mockPrimitives.Button && props.children === 'Refresh').props.onClick();
    assert.equal(sidebarPresent(), false);
    reclaimView.dispose();

    const hostNode = find(view, ({ type }) => type?.name === 'HostCard');
    const hostCard = mount(hostNode.type);
    const sshHost = {
      id: 'ssh', type: 'ssh', name: 'Test SSH host', sshTarget: 'example',
      auth: { codex: { loggedIn: true } }, lastProbes: { codex: { ok: true } },
    };
    const mountRow = { id: 'workspace', inSidebar: false, anchorExists: true };
    const hostProps = { ...hostNode.props, host: sshHost, enginesEnabled: { codex: { enabled: true } }, mounts: [mountRow] };
    let reattached;
    hostProps.onReattachMount = (id) => { reattached = id; };
    const mountsNode = () => find(hostCard.render(hostProps), ({ type }) => type?.name === 'HostMountsInline');
    const mountsView = mount(mountsNode().type);
    const renderMounts = () => mountsView.render(mountsNode().props);
    const mountsOpen = (tree = renderMounts()) => disclosure(tree).props['aria-expanded'];
    assert.equal(find(hostCard.render(hostProps), rawControl), undefined);
    assert.equal(find(renderMounts(), rawControl), undefined);
    assert.equal(mountsOpen(), true);
    find(renderMounts(), ({ props }) => props['data-mount-reattach']).props.onClick();
    assert.equal(reattached, 'workspace');
    hostProps.mounts = [{ ...mountRow, inSidebar: true }];
    assert.equal(mountsOpen(), true, 'repairing the mount keeps both the host and workspaces expanded');
    const healthyMounts = mount(mountsNode().type);
    assert.equal(mountsOpen(healthyMounts.render(mountsNode().props)), false);
    healthyMounts.dispose();
    disclosure(renderMounts()).props.onClick();
    assert.equal(mountsOpen(), false);
    hostProps.mounts = [mountRow];
    renderMounts();
    assert.equal(mountsOpen(), true, 'a newly broken mount reopens the mount list');
    mountsView.dispose();
    let hostEdit;
    hostProps.onSaveEdit = (payload) => { hostEdit = payload; };
    const byButtonText = (label) => ({ type, props }) => type === mockPrimitives.Button && props.children === label;
    find(hostCard.render(hostProps), byButtonText('Host settings')).props.onClick();
    const editorNode = hostCard.render(hostProps);
    assert.equal(editorNode.type.name, 'HostEditorForm');
    const editorView = mount(editorNode.type);
    const editor = editorView.render(editorNode.props);
    assert.equal(find(editor, rawControl), undefined);
    const platformNode = selector(editor, 'System icon');
    const platformView = mount(platformNode.type);
    const platform = renderSelect(platformView, platformNode);
    assert.equal(platform.selectedId, 'auto');
    platform.onSelect('darwin');
    editorView.render(editorNode.props).props.onSubmit({ preventDefault() {} });
    assert.equal(hostEdit.platform, 'darwin');
    platformView.dispose();
    editorView.dispose();
    hostCard.dispose();

    const localCard = mount(hostNode.type);
    const engineNode = find(localCard.render(hostNode.props), ({ props }) => props.id === 'codex');
    const hostEngine = mount(engineNode.type);
    const loginRequests = [];
    const loginProps = { ...engineNode.props, onStartLogin: (...args) => loginRequests.push(args) };
    const loginTree = () => hostEngine.render(loginProps);
    const byMenu = ({ type }) => type === mockPrimitives.Menu;
    const loginMenu = () => find(loginTree(), byMenu).props;
    const menuLabel = (menu) => menu.anchor.props.children.props.children[0];
    assert.equal(menuLabel(loginMenu()), 'Sign in');
    loginMenu().anchor.props.onClick();
    assert.equal(loginMenu().open, true);
    loginMenu().onSelect('apiKey');
    assert.equal(loginMenu().open, false);
    const formNode = ({ type }) => type === 'form';
    const inputNode = ({ type }) => type === mockPrimitives.Input;
    let prevented = 0;
    const submit = { preventDefault: () => { prevented++; } };
    find(find(loginTree(), formNode), inputNode).props.onChange({ target: { value: ' example-key ' } });
    const keyForm = find(loginTree(), formNode);
    assert.equal(find(keyForm, byButtonText('Sign in')).props.type, 'submit');
    await keyForm.props.onSubmit(submit);
    assert.deepEqual(loginRequests, [['local', 'codex', { method: 'apiKey', apiKey: 'example-key' }]]);

    const oauthRequests = [];
    loginProps.host = { ...loginProps.host, auth: { codex: { activeFlow: { flowId: 'flow' } } } };
    loginProps.onSubmitLogin = (...args) => oauthRequests.push(args);
    const authNode = find(loginTree(), ({ type }) => type?.name === 'AuthFlow');
    const authFlow = mount(authNode.type);
    const renderAuth = () => authFlow.render(authNode.props);
    find(find(renderAuth(), formNode), inputNode).props.onChange({ target: { value: ' callback ' } });
    const callbackForm = find(renderAuth(), formNode);
    assert.equal(find(callbackForm, byButtonText('Finish sign-in')).props.type, 'submit');
    assert.equal(find(callbackForm, byButtonText('Cancel')).props.type, 'button');
    callbackForm.props.onSubmit(submit);
    assert.deepEqual(oauthRequests, [['local', 'codex', 'flow', 'callback']]);
    assert.equal(prevented, 2);
    authFlow.dispose();
    for (const id of ['antigravity', 'codex']) {
      let logoutCalls = 0;
      const engine = mount(engineNode.type);
      const signedIn = { ...loginProps, id, onLogout: async () => { logoutCalls++; return true; },
        host: { ...loginProps.host, auth: { [id]: { loggedIn: true } } } };
      const tree = () => engine.render(signedIn);
      const actionBar = find(tree(), (node) => node.props.className === 'dab-actions' && find(node, byMenu));
      assert.equal(actionBar.props.children.filter(Boolean).length, 2);
      assert.ok(find(actionBar, byButtonText('Test')));
      const menu = () => find(tree(), byMenu).props;
      assert.equal(menuLabel(menu()), 'Manage sign-in');
      assert.deepEqual([menu().portal, menu().align, menu().dense], [true, 'end', true]);
      menu().anchor.props.onClick();
      assert.deepEqual(menu().items.map(({ id }) => id), id === 'antigravity' ? ['relogin', 'logout'] : ['oauth', 'device', 'apiKey', 'logout']);
      menu().onSelect('logout');
      assert.equal(menu().open, false);
      assert.equal(logoutCalls, 0);
      find(tree(), byButtonText('Cancel')).props.onClick();
      assert.equal(find(tree(), byButtonText('Confirm sign-out')), undefined);
      menu().anchor.props.onClick();
      menu().onSelect('logout');
      await find(tree(), byButtonText('Confirm sign-out')).props.onClick();
      assert.equal(logoutCalls, 1);
      assert.equal(find(tree(), byButtonText('Confirm sign-out')), undefined);
      engine.dispose();
    }
    hostEngine.dispose();
    localCard.dispose();
    settings.dispose();

    const toolRow = registered.get('conversation.chat.node');
    for (const [data, label] of [
      [{ category: 'command' }, 'Run command'],
      [{ category: 'tool', name: 'apply_patch' }, 'Edit file'],
      [{ category: 'search' }, 'Search'],
      [{ category: 'mcp', name: 'mcp_dsh-subagents_dsh_schedule', target: '创建定时任务 · Morning review' }, 'Schedule'],
      [{ category: 'command', name: 'dsh-subagents/dsh_job' }, 'Background job'],
      [{ category: 'tool', name: 'mcp_dsh-subagents_dsh_spawn_subagent' }, 'Start child conversation'],
      [{ category: 'tool', name: 'update_steps', label: '工具调用' }, 'Tool call'],
      [{ category: 'tool', name: 'github/create_issue', label: '工具调用' }, 'MCP tool'],
      [{ category: 'tool', name: 'unknown', label: '定时任务' }, 'Tool call'],
      [{ name: 'tool', label: 'Custom operation' }, 'Custom operation'],
    ]) {
      const row = mount(toolRow);
      const props = { node: { data: { label: '工具调用', ...data } } };
      const getTitle = (tree) => find(tree, ({ type }) => type === mockPrimitives.DisclosureRow).props.title;
      const rendered = row.render(props);
      assert.equal(getTitle(rendered), label);
      if (data.target) {
        const collapsed = find(rendered, ({ type }) => type === mockPrimitives.DisclosureRow).props.collapsedContent;
        assert.equal(find(collapsed, ({ type }) => type === mockPrimitives.TextShimmer).props.children, 'Create schedule · Morning review');
      }
      if (data.category === 'command' && !data.name) {
        locale = 'zh';
        onLocaleChange();
        assert.equal(getTitle(row.render(props)), '运行命令');
        locale = 'en';
        onLocaleChange();
      }
      row.dispose();
    }

    const picker = mount(registered.get('workspace.picker.directoryFlow'));
    let cancelled = 0;
    const pickerProps = { open: true, listDirectory: async () => ({ path: '/workspace' }) };
    const onCancel = () => { cancelled += 1; };
    const busyTree = picker.render({ ...pickerProps, busy: true, onCancel });
    assert.equal(busyTree.type, mockPrimitives.Modal);
    assert.equal(busyTree.props.headless, true);
    assert.equal(busyTree.props.open, true);
    busyTree.props.onClose();
    assert.equal(cancelled, 0);
    const readyTree = picker.render({ ...pickerProps, busy: false, onCancel });
    readyTree.props.onClose();
    assert.equal(cancelled, 1);
    assert.equal(picker.render({ ...pickerProps, open: false, onCancel }), null);
    picker.dispose();
    await flush();

    const proxy = 'http://127.0.0.1:3128';
    state.sshConfig = { exists: true, hosts: [{ alias: 'test-host' }] };
    for (const [httpProxy, expectedDefault] of [['[redacted]', ''], [proxy, proxy]]) {
      state.hosts[0].env = { HTTPS_PROXY: '[redacted]', HTTP_PROXY: httpProxy };
      const directory = mount(registered.get('workspace.picker.directoryFlow'));
      directory.render(pickerProps);
      await flush();
      find(directory.render(pickerProps), ({ props }) => props['data-host-tab'] === '__add_ssh__').props.onClick();
      const ssh = find(directory.render(pickerProps), ({ type }) => type?.name === 'SshHostPicker');
      assert.equal(ssh.props.defaultProxy, expectedDefault);
      const sshPicker = mount(ssh.type);
      const submissions = [];
      const renderSsh = () => sshPicker.render({
        ...ssh.props,
        defaultProxy: expectedDefault || '[redacted]',
        onQuickAdd: (host) => submissions.push(host.env),
        onManualAdd: (host) => submissions.push(host.env),
      });
      const proxyInput = (tree) => find(tree, ({ type, props }) =>
        type === mockPrimitives.Input && props.className === 'dab-mono');
      const quickAdd = () => find(
        find(renderSsh(), ({ props }) => props['data-ssh-candidate'] === 'test-host'),
        ({ type }) => type === mockPrimitives.Button,
      ).props.onClick();
      assert.equal(proxyInput(renderSsh()).props.value, expectedDefault);
      quickAdd();
      proxyInput(renderSsh()).props.onChange({ target: { value: '  [redacted]  ' } });
      quickAdd();
      find(renderSsh(), ({ type, props }) => type === 'button' && props.className === 'dab-link-btn').props.onClick();
      find(renderSsh(), ({ type, props }) => type === mockPrimitives.Input && props.required).props.onChange({ target: { value: 'manual-host' } });
      find(renderSsh(), ({ type }) => type === 'form').props.onSubmit({ preventDefault() {} });
      assert.deepEqual(submissions, [
        expectedDefault ? { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, NO_PROXY: 'localhost,127.0.0.1,::1' } : {},
        {},
        {},
      ]);
      sshPicker.dispose();
      directory.dispose();
    }
    delete state.hosts[0].env;
    delete state.sshConfig;

    const emit = () => stream.onmessage({
      data: JSON.stringify({ type: 'open-subagent', parentSessionId: 'parent', childId: 'child' }),
    });
    emit();
    assert.equal(sidebarListeners.size, 1);
    assert.equal(schedules.size, 1);
    assert.equal(intervals.size, 1);
    childReady = true;
    for (const listener of sidebarListeners) listener();
    assert.equal(opened.length, 1);
    assert.match(opened[0], /subagentchat\/session\/child/);
    assert.equal(sidebarListeners.size, 0);
    assert.equal(schedules.size, 0);
    assert.equal(intervals.size, 0);
    const spawnRow = mount(toolRow);
    const spawnTree = spawnRow.render({ ...toolInjection, sessionId: 'tool-parent', node: {
      data: { name: 'dsh_spawn_subagent', status: 'completed', output: '{"ok":true,"childId":"child"}' },
    } });
    find(spawnTree, ({ type }) => type === mockPrimitives.DisclosureRow).props.headerAccessory.props.onClick({ stopPropagation() {} });
    assert.equal(opened.length, 2);
    assert.match(opened[1], /subagentchat\/session\/child/);
    assert.equal(new URL(opened[1]).searchParams.get('parent'), 'tool-parent');
    spawnRow.dispose();
    childReady = false;
    emit();
    assert.equal(sidebarListeners.size, 1);
    for (const dispose of effects.reverse()) dispose?.();
    assert.equal(stream.closed, true);
    assert.equal(sidebarListeners.size, 0);
    assert.equal(schedules.size, 0);
    assert.equal(intervals.size, 0);
    assert.equal(styleNodes.size, 0);
    assert.equal(opened.length, 2);

    effects.length = 0;
    state.ui.showSidebarEntry = true;
    client.apply(mockCtx);
    await flush();
    assert.ok(registered.has('main') && registered.has('sidebar.panellist'));
    const liveMain = registered.get('main')();
    const livePage = find(liveMain.type(liveMain.props), ({ type }) => type === modal.type);
    const sidebarSettings = mount(livePage.type);
    sidebarSettings.render(livePage.props);
    await flush();
    const failAfterUnmount = deferSave();
    sidebarSwitch(sidebarSettings.render(livePage.props)).props.onChange(false);
    assert.equal(sidebarPresent(), false);
    sidebarSettings.dispose();
    await flush();
    failAfterUnmount('Disable sidebar failed');
    await flush();
    assert.equal(sidebarPresent(), true, 'failed writes restore the sidebar even after the initiating page unmounts');
    for (const dispose of effects.reverse()) dispose?.();
    assert.equal(registered.has('main'), false);
    assert.equal(registered.has('sidebar.panellist'), false);
    assert.equal(styleNodes.size, 0);

    effects.length = 0;
    slotMode = 'async';
    client.apply(mockCtx);
    await flush();
    const [mainScope, sidebarScope] = dynamicScopes;
    mainScope.fire();
    assert.equal(registered.has('main'), true);
    assert.equal(registered.has('sidebar.panellist'), false);
    const scopedModal = registered.get('settings.section')();
    scopedModal.props.onSidebarPreference(false);
    assert.equal(mainScope.unregistered, 1);
    assert.equal(mainScope.disposed, 1);
    assert.equal(sidebarScope.disposed, 1);
    sidebarScope.fire();
    assert.equal(sidebarScope.registrations, 0, 'disposed inject callbacks cannot register later');
    assert.equal(registered.has('main'), false);
    assert.equal(registered.has('sidebar.panellist'), false);

    slotMode = 'shared';
    scopedModal.props.onSidebarPreference(true);
    assert.equal(sidebarPresent(), true);
    for (const dispose of effects.reverse()) dispose?.();
    assert.deepEqual(dynamicScopes.slice(2).map((scope) => scope.unregistered), [1, 1]);
    assert.equal(sidebarPresent(), false);
    assert.equal(styleNodes.size, 0);
  });

  await test('Batch 1: Multiple style acquisitions share one element until the last release', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client', 'modules', 'styles.cjs'), 'utf8');
    const nodes = new Set();
    const document = {
      createElement() {
        const node = { dataset: {}, remove: () => nodes.delete(node) };
        return node;
      },
      head: { appendChild: (node) => nodes.add(node) },
    };
    const module = { exports: {} };
    new Function('document', 'module', src)(document, module);
    const { acquireStyle, STYLE_ID } = module.exports;
    const first = acquireStyle();
    const second = acquireStyle();
    assert.equal(nodes.size, 1);
    assert.equal([...nodes][0].dataset.pluginCss, STYLE_ID);
    first();
    first();
    assert.equal(nodes.size, 1);
    second();
    assert.equal(nodes.size, 0);
    const third = acquireStyle();
    assert.equal(nodes.size, 1);
    third();
    assert.equal(nodes.size, 0);
  });

  await test('QuotaManager: Codex/Antigravity normalization, sparse push merge, token refresh retry, SSH fallback, cache/stale, and /hosts/quota route', async () => {
    // 1. Codex normalization + sparse notification merge
    const cxNorm = normalizeCodexRateLimits({
      ordinaryUsageAllowed: true,
      rateLimits: {
        limitId: 'codex',
        planType: 'plus',
        primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: 1796281162 },
        secondary: { usedPercent: 35, windowDurationMins: 10080, resetsAt: 1796818859 },
        credits: { hasCredits: false, unlimited: false, balance: '0' },
      },
      rateLimitsByLimitId: {
        codex: {
          limitId: 'codex',
          planType: 'plus',
          primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: 1796281162 },
          secondary: { usedPercent: 35, windowDurationMins: 10080, resetsAt: 1796818859 },
          credits: { hasCredits: false, unlimited: false, balance: '0' },
        },
      },
      rateLimitResetCredits: { availableCount: 2 },
    });
    assert.equal(cxNorm.status, 'ok');
    assert.equal(cxNorm.plan, 'Plus');
    assert.equal(cxNorm.groups.length, 1);
    assert.equal(cxNorm.groups[0].windows[0].windowKind, '5h');
    assert.equal(cxNorm.groups[0].windows[0].remainingPercent, 100);
    assert.equal(cxNorm.groups[0].windows[0].resetAt, null); // 0% used omits rolling default reset
    assert.equal(cxNorm.groups[0].windows[1].windowKind, 'weekly');
    assert.equal(cxNorm.groups[0].windows[1].remainingPercent, 65);
    assert.ok(cxNorm.groups[0].windows[1].resetAt);
    assert.equal(cxNorm.credits?.resetCreditsAvailable, 2);

    const cxMerged = mergeCodexRateLimitUpdate(cxNorm, {
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: 18, windowDurationMins: 300, resetsAt: 1796281162 },
        secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: 1796818859 },
      },
    });
    assert.equal(cxMerged.plan, 'Plus');
    assert.equal(cxMerged.credits?.resetCreditsAvailable, 2);
    assert.equal(cxMerged.groups[0].windows[0].remainingPercent, 82);
    assert.ok(cxMerged.groups[0].windows[0].resetAt);

    // 2. Antigravity normalization (dual groups, 5h sorted before weekly, untouched omits reset, fallback fetchAvailableModels)
    const agNorm = normalizeAntigravityQuota({
      loadCodeAssist: { paidTier: { name: 'Google AI Ultra' } },
      summary: {
        groups: [
          {
            displayName: 'Claude and GPT models',
            buckets: [
              { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 0.14, resetTime: '2026-12-03T02:45:44Z' },
              { bucketId: '3p-5h', window: '5h', remainingFraction: 1, resetTime: '2026-12-03T07:00:00Z' },
            ],
          },
          {
            displayName: 'Gemini Models',
            buckets: [
              { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.91, resetTime: '2026-12-08T06:30:25Z' },
              { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.96, resetTime: '2026-12-03T06:57:12Z' },
            ],
          },
        ],
      },
    });
    assert.equal(agNorm.status, 'ok');
    assert.equal(agNorm.plan, 'Google AI Ultra');
    assert.deepEqual(agNorm.groups.map((g) => g.id), ['gemini', 'thirdParty']);
    assert.deepEqual(agNorm.groups[0].windows.map((w) => w.windowKind), ['5h', 'weekly']);
    assert.equal(agNorm.groups[0].windows[0].remainingPercent, 96);
    assert.equal(agNorm.groups[1].windows[0].remainingPercent, 100);
    assert.equal(agNorm.groups[1].windows[0].resetAt, null);
    assert.equal(agNorm.groups[1].windows[1].remainingPercent, 14);

    // Fallback when Gemini group missing from summary
    const agFallback = normalizeAntigravityQuota({
      summary: {
        groups: [
          { displayName: 'Claude and GPT models', buckets: [{ bucketId: '3p-5h', window: '5h', remainingFraction: 0.8 }] },
        ],
      },
      availableModels: {
        models: {
          'gemini-4-neon-high': { quotaInfo: { remainingFraction: 0.72, resetTime: '2026-12-03T06:57:12Z' } },
          'gemini-internal-test': { isInternal: true, quotaInfo: { remainingFraction: 0.01 } },
        },
      },
    });
    assert.deepEqual(agFallback.groups.map((g) => g.id), ['gemini', 'thirdParty']);
    assert.equal(agFallback.groups[0].windows[0].remainingPercent, 72);

    // 3. Token parser, proxy bypass & SSRF allowlist
    const parsedTok = parseAntigravityTokenFile(
      JSON.stringify({ token: { access_token: 'tok-xyz', expiry: '2026-12-03T03:00:00Z' } }),
      Date.parse('2026-12-03T02:00:00Z')
    );
    assert.equal(parsedTok?.accessToken, 'tok-xyz');
    assert.equal(parsedTok?.isExpired, false);
    const expiredTok = parseAntigravityTokenFile(
      JSON.stringify({ token: { access_token: 'tok-old', expiry: '2026-12-03T02:00:30Z' } }),
      Date.parse('2026-12-03T02:00:00Z')
    );
    assert.equal(expiredTok?.isExpired, true);
    assert.equal(shouldBypassProxy('daily-cloudcode-pa.googleapis.com', 'localhost,.googleapis.com'), true);
    assert.equal(shouldBypassProxy('daily-cloudcode-pa.googleapis.com', 'localhost,127.0.0.1'), false);
    assert.equal(resolveHostProxyConfig({ HTTPS_PROXY: 'http://127.0.0.1:7890' }, {}).proxyUrl, 'http://127.0.0.1:7890');
    await assert.rejects(() => httpsPostJson('https://example.com/v1', {}), /disallowed quota endpoint/i);

    // 4. QuotaManager local 401 token refresh retry + cache + stale fallback + SSH retry
    const dataDir = path.join(tmpRoot, 'quota-mgr-test');
    const store = new BridgeStore({ dataDir });
    const localHost = store.getLocalHost();
    const agAuthDir = store.getAuthDirForHost(localHost, 'antigravity');
    const tokFile = path.join(agAuthDir, 'antigravity-acp', 'antigravity-oauth-token');
    fs.mkdirSync(path.dirname(tokFile), { recursive: true });
    fs.writeFileSync(tokFile, JSON.stringify({
      token: { access_token: 'stale-tok', expiry: new Date(Date.now() + 3600_000).toISOString() },
    }));

    let refreshTokenCalls = 0;
    let httpCalls = 0;
    let failHttp = false;
    const qm = new QuotaManager({
      store,
      authManager: { isAuthorizedForRun: () => true },
      antigravity: {
        async refreshHostToken() {
          refreshTokenCalls += 1;
          fs.writeFileSync(tokFile, JSON.stringify({
            token: { access_token: 'fresh-tok', expiry: new Date(Date.now() + 3600_000).toISOString() },
          }));
          return true;
        },
      },
      codex: {
        async readHostRateLimits() {
          return {
            rateLimits: {
              limitId: 'codex',
              planType: 'pro',
              primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 1796281162 },
              secondary: { usedPercent: 25, windowDurationMins: 10080, resetsAt: 1796818859 },
            },
          };
        },
      },
      hostRunner: {
        _remoteCount: 0,
        async fetchRemoteAntigravityQuota() {
          this._remoteCount += 1;
          if (this._remoteCount === 1) return { ok: false, needsRefresh: true };
          return {
            ok: true,
            loadCodeAssist: { paidTier: { name: 'Google AI Pro' } },
            summary: {
              groups: [{ displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.88 }] }],
            },
          };
        },
      },
      httpPost: async (url, _body, headers) => {
        httpCalls += 1;
        if (failHttp) throw new Error('network down');
        if (headers.authorization === 'Bearer stale-tok') return { status: 401, json: null, text: '' };
        if (url.endsWith(':loadCodeAssist')) {
          return { status: 200, json: { cloudaicompanionProject: 'proj-1', paidTier: { name: 'Google AI Ultra' } }, text: '' };
        }
        return {
          status: 200,
          json: {
            groups: [
              { displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.92, resetTime: '2026-12-03T06:00:00Z' }] },
            ],
          },
          text: '',
        };
      },
      logger: { info() {}, warn() {}, error() {} },
    });

    // Local 401 triggers refreshHostToken once and succeeds on retry
    const agSnap = await qm.refreshHostEngine(localHost, 'antigravity', { force: true });
    assert.equal(refreshTokenCalls, 1);
    assert.equal(agSnap.status, 'ok');
    assert.equal(agSnap.plan, 'Google AI Ultra');
    assert.equal(agSnap.groups[0].windows[0].remainingPercent, 92);

    // Cache hit avoids redundant HTTP calls
    const callsBeforeCache = httpCalls;
    const cachedAg = await qm.refreshHostEngine(localHost, 'antigravity', { force: false });
    assert.equal(httpCalls, callsBeforeCache);
    assert.equal(cachedAg.groups[0].windows[0].remainingPercent, 92);

    // Forced refresh error keeps prior snapshot with stale: true
    failHttp = true;
    const staleAg = await qm.refreshHostEngine(localHost, 'antigravity', { force: true });
    assert.equal(staleAg.status, 'ok');
    assert.equal(staleAg.stale, true);
    assert.match(staleAg.error, /network down/);
    failHttp = false;

    // SSH host needsRefresh triggers refreshHostToken and succeeds
    const sshHost = store.upsertHost({ type: 'ssh', name: 'C617', sshTarget: 'c617' });
    const sshSnap = await qm.refreshHostEngine(sshHost, 'antigravity', { force: true });
    assert.equal(sshSnap.status, 'ok');
    assert.equal(sshSnap.plan, 'Google AI Pro');
    assert.equal(sshSnap.groups[0].windows[0].remainingPercent, 88);

    // Codex push notification updates cached snapshot
    const cxSnap = await qm.refreshHostEngine(localHost, 'codex', { force: true });
    assert.equal(cxSnap.plan, 'Pro');
    assert.equal(cxSnap.groups[0].windows[0].remainingPercent, 90);
    qm.ingestCodexNotification(localHost.id, {
      rateLimits: { limitId: 'codex', primary: { usedPercent: 45, windowDurationMins: 300, resetsAt: 1796281162 } },
    });
    assert.equal(qm.getCached(localHost.id, 'codex').groups[0].windows[0].remainingPercent, 55);

    qm.clearHost(localHost.id, 'codex');
    assert.equal(qm.getCached(localHost.id, 'codex'), null);
    qm.dispose();

    // 5. Route contract test under strict Cordis Proxy + http://dsh.internal origin checks
    const routeDataDir = path.join(tmpRoot, 'quota-route-test');
    const routes = new Map();
    const disposers = [];
    const strictCtx = new Proxy({
      llm: { registerAdapter: () => () => {} },
      agents: new Map(),
      agentPresets: { register: () => () => {} },
      connection: {
        fetch: {
          register(spec) {
            routes.set(spec.path, spec.fetch);
            return () => routes.delete(spec.path);
          },
        },
      },
      logger: { info() {}, warn() {}, error() {} },
      get(key) { return Object.hasOwn(this, key) ? this[key] : undefined; },
      inject(deps, cb) { if (deps.every((d) => Object.hasOwn(this, d))) cb(strictCtx); },
      effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {}; },
      on() { return () => {}; },
      emit() {},
    }, {
      get(target, prop) {
        if (typeof prop === 'string' && !(prop in target)) {
          throw new Error(`cannot get property "${prop}" without inject`);
        }
        return target[prop];
      },
    });
    applyPlugin(strictCtx, { dataDir: routeDataDir });
    const quotaFetch = routes.get('/api/agent-bridge/hosts/quota');
    assert.ok(quotaFetch);

    // Cross-origin rejected (403)
    const crossRes = await quotaFetch(new Request('http://dsh.internal/api/agent-bridge/hosts/quota', {
      method: 'POST',
      headers: { host: '127.0.0.1:3080', origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ hostId: 'local' }),
    }));
    assert.equal(crossRes.status, 403);

    // Invalid engine rejected (400)
    const badEngRes = await quotaFetch(new Request('http://dsh.internal/api/agent-bridge/hosts/quota', {
      method: 'POST',
      headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080', 'content-type': 'application/json' },
      body: JSON.stringify({ hostId: 'local', engine: 'unknown' }),
    }));
    assert.equal(badEngRes.status, 400);

    // Same-origin valid request returns 200 with quotas and state.hosts[0].quotas
    const okRes = await quotaFetch(new Request('http://dsh.internal/api/agent-bridge/hosts/quota', {
      method: 'POST',
      headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080', 'content-type': 'application/json' },
      body: JSON.stringify({ hostId: 'local' }),
    }));
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.ok, true);
    assert.equal(okJson.hostId, 'local');
    assert.ok(okJson.state?.hosts?.[0]?.quotas);
    for (const d of disposers) await d();
  });

  await test('HostCard quota UI & i18n: renders Codex/Antigravity progressbars, low-quota levels, error retry, and zh/en key parity', async () => {
    const req = createRequire(import.meta.url);
    const i18nMod = req(path.join(REPO_ROOT, 'src', 'client', 'modules', 'i18n.cjs'));
    const zhQuotaKeys = Object.keys(i18nMod.ZH_DICT).filter((k) => k.startsWith('quota.')).sort();
    const enQuotaKeys = Object.keys(i18nMod.EN_DICT).filter((k) => k.startsWith('quota.')).sort();
    assert.ok(zhQuotaKeys.length >= 18);
    assert.deepEqual(zhQuotaKeys, enQuotaKeys);

    const Module = req('node:module');
    const hostsPath = req.resolve(path.join(REPO_ROOT, 'src', 'client', 'modules', 'hosts-ui.cjs'));
    const savedHosts = req.cache[hostsPath];
    const origLoad = Module._load;
    const renderTree = (node) => {
      if (node === null || node === undefined || typeof node === 'boolean') return null;
      if (Array.isArray(node)) return node.map(renderTree);
      if (typeof node !== 'object') return node;
      if (typeof node.type === 'function') return renderTree(node.type(node.props || {}));
      const { children, ...rest } = node.props || {};
      return { type: node.type, props: rest, children: renderTree(children) };
    };
    const findAll = (tree, pred, acc = []) => {
      if (!tree || typeof tree !== 'object') return acc;
      if (Array.isArray(tree)) {
        for (const item of tree) findAll(item, pred, acc);
        return acc;
      }
      if (pred(tree)) acc.push(tree);
      findAll(tree.children, pred, acc);
      return acc;
    };
    const stubPrim = new Proxy({}, { get: (_t, prop) => (props) => ({ type: String(prop), props }) });
    const stubReact = {
      useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
      useMemo: (fn) => fn(),
      useEffect: () => {},
      useCallback: (fn) => fn,
      useRef: (v) => ({ current: v }),
    };
    const stubJsx = {
      jsx: (type, props) => ({ type, props: props || {} }),
      jsxs: (type, props) => ({ type, props: props || {} }),
    };
    Module._load = function (spec, parent, isMain) {
      if (spec === 'react') return stubReact;
      if (spec === 'react/jsx-runtime') return stubJsx;
      if (spec === '@deepseek-ai/dsh-client-ui-primitives') return stubPrim;
      return origLoad.apply(this, arguments);
    };
    try {
      delete req.cache[hostsPath];
      const { HostCard } = req(hostsPath);
      const tree = renderTree({
        type: HostCard,
        props: {
          host: {
            id: 'local',
            type: 'local',
            name: 'Local',
            platform: 'win32/x64',
            auth: {
              antigravity: { loggedIn: true, account: 'dev@example.com' },
              codex: { loggedIn: true, account: 'dev@example.com' },
            },
            lastProbes: { antigravity: { ok: true }, codex: { ok: true } },
            quotas: {
              antigravity: {
                engine: 'antigravity',
                status: 'ok',
                plan: 'Google AI Ultra',
                groups: [
                  { id: 'gemini', labelKey: 'quota.group.gemini', label: 'Gemini', windows: [{ id: 'gemini-5h', windowKind: '5h', remainingPercent: 96, usedPercent: 4, resetAt: '2099-01-01T00:00:00Z' }] },
                  { id: 'thirdParty', labelKey: 'quota.group.thirdParty', label: 'Claude / GPT', windows: [{ id: '3p-weekly', windowKind: 'weekly', remainingPercent: 8, usedPercent: 92, resetAt: '2099-01-01T00:00:00Z' }] },
                ],
              },
              codex: {
                engine: 'codex',
                status: 'error',
                plan: '',
                groups: [],
                error: 'network down',
              },
            },
          },
          mounts: [],
          enginesEnabled: { antigravity: { enabled: true }, codex: { enabled: true } },
          busyKey: '',
          quotaLoading: new Set(),
          onRefreshQuota: () => {},
        },
      });
      assert.equal(findAll(tree, (n) => typeof n.props?.['data-host-quota'] === 'string').length, 2);
      assert.equal(findAll(tree, (n) => n.props?.role === 'progressbar').length, 2);
      assert.equal(findAll(tree, (n) => n.props?.className === 'dab-quota-fill' && n.props?.['data-level'] === 'low').length, 1);
      assert.equal(findAll(tree, (n) => n.props?.['data-quota-status'] === 'error').length, 1);
      assert.equal(findAll(tree, (n) => typeof n.props?.['data-quota-refresh'] === 'string').length, 2);

      // Logged-in engine with quota=null still exposes an idle refresh trigger
      const idleTree = renderTree({
        type: HostCard,
        props: {
          host: {
            id: 'ssh-1',
            type: 'ssh',
            name: 'Remote',
            sshTarget: 'user@example',
            platform: 'linux/x64',
            auth: { antigravity: { loggedIn: true }, codex: { loggedIn: false } },
            lastProbes: { antigravity: { ok: true } },
            quotas: { antigravity: null, codex: null },
          },
          mounts: [],
          enginesEnabled: { antigravity: { enabled: true }, codex: { enabled: true } },
          busyKey: '',
          quotaLoading: new Map(),
          onRefreshQuota: () => {},
        },
      });
      assert.equal(findAll(idleTree, (n) => n.props?.['data-quota-status'] === 'idle').length, 1);
      assert.equal(findAll(idleTree, (n) => n.props?.['data-quota-refresh'] === 'ssh-1:antigravity').length, 1);
    } finally {
      Module._load = origLoad;
      delete req.cache[hostsPath];
      if (savedHosts) req.cache[hostsPath] = savedHosts;
    }
  });

  await test('QuotaManager: clearHost epoch invalidation, auth-before-TTL, port & proxy URIError guards', async () => {
    const qmMod = await import('../../src/quota-manager.js');
    const { QuotaManager, httpsPostJson } = qmMod;

    // 1) Non-443 port blocked; invalid % in proxy password fails cleanly instead of leaking timer
    await assert.rejects(
      () => httpsPostJson('https://daily-cloudcode-pa.googleapis.com:8443/v1internal:loadCodeAssist', {}),
      /Blocked disallowed quota endpoint/
    );
    await assert.rejects(
      () => httpsPostJson('https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist', {}, {}, {
        proxyUrl: 'http://user:p%ZZ@127.0.0.1:1',
        timeoutMs: 1200,
      }),
      /Proxy connection failed|timed out/i
    );

    // 2) Slow in-flight fetch invalidated by clearHost cannot resurrect cache or block new force fetch
    let releaseFirst;
    const firstGate = new Promise((r) => { releaseFirst = r; });
    let callCount = 0;
    let authorized = true;
    const qm = new QuotaManager({
      store: { getEngineConfig: () => ({ enabled: true }) },
      authManager: { isAuthorizedForRun: () => authorized },
      codex: {
        readHostRateLimits: async () => {
          callCount += 1;
          const idx = callCount;
          if (idx === 1) await firstGate;
          return {
            rateLimits: {
              planType: idx === 1 ? 'old_plan' : 'new_plan',
              primary: { usedPercent: idx === 1 ? 90 : 10, windowDurationMins: 300, resetsAt: 4102444800 },
            },
          };
        },
      },
      ttlMs: 120_000,
    });
    const localHost = { id: 'local', type: 'local' };
    const pOld = qm.refreshHostEngine(localHost, 'codex', { force: true });
    // Simulate account switch / logout clearing host before pOld finishes
    qm.clearHost('local', 'codex');
    const pNew = qm.refreshHostEngine(localHost, 'codex', { force: true });
    const newSnap = await pNew;
    assert.equal(newSnap.plan, 'new_plan');
    assert.equal(callCount, 2, 'must not coalesce onto cleared pre-switch inFlight promise');
    releaseFirst();
    await pOld;
    assert.equal(qm.getCached('local', 'codex')?.plan, 'new_plan', 'stale pOld must not overwrite cache');

    // 3) Auth check runs before TTL cache hit
    authorized = false;
    const revoked = await qm.refreshHostEngine(localHost, 'codex', { force: false });
    assert.equal(revoked.status, 'unauthenticated');
    assert.equal(qm.getCached('local', 'codex'), null);
    qm.dispose();
  });
}
