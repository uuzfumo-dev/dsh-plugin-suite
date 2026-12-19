import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { mock } from 'node:test';
import { BridgeStore } from '../../src/store.js';
import {
  HostRunner,
  MAX_PREVIEW_BYTES,
  decodeFilePreview,
  runCommandCapture,
} from '../../src/host-runner.js';
import { isSameOriginOrTrustedProxy } from '../../src/host-restart.js';
import {
  MAX_DIFF_FILES,
  MAX_DIFF_FIELD_CHARS,
  MAX_DIFF_TOTAL_CHARS,
  buildAcpToolEvent,
  buildCodexToolEvent,
  createTurnToolTracker,
} from '../../src/tool-trajectory.js';
import { createFileLinkStreamFilter, parseFileLinkUrl } from '../../src/file-links.js';
import filePaths from '../../src/client/modules/file-paths.cjs';

export async function run({ test, tmpRoot, mountTestPlugin }) {
  await test('File URL parser normalizes paths and validates safe line ranges', () => {
    assert.equal(filePaths.normalizeDisplayPath('/d:\\demo\\a.txt'), 'd:/demo/a.txt');
    assert.equal(filePaths.normalizeDisplayPath('/d:\\demo\\a.txt', true), '/d:\\demo\\a.txt');
    assert.deepEqual(parseFileLinkUrl('FILE://localhost/d:%5Cdemo%5Csub%5C..%5C%2Ea.txt#L10C5-L20C8'),
      { path: 'D:/demo/.a.txt', lineStart: 10, lineEnd: 20 });
    assert.deepEqual(parseFileLinkUrl('file:///workspace/./demo/sub/../a%20%23.txt#L3C4'),
      { path: '/workspace/demo/a #.txt', lineStart: 3, lineEnd: null });
    assert.deepEqual(parseFileLinkUrl('file:///../../a'), { path: '/a', lineStart: null, lineEnd: null });
    for (const url of [
      'file://example.test/workspace/demo', 'https://example.test/', 'file:////example.test/share',
      'file:///%5Cexample.test/share', 'file:///C:/demo/a:stream', 'file:///demo/a?query',
      'file:///demo/%00', 'file:///demo/%0A', 'file:///demo/%0D', 'file:///demo/%FF', 'file:///demo/%',
      'file:///demo/a\r\n', 'file:///demo/a#abc', 'file:///demo/a#', 'file:///demo/a#L0',
      'file:///demo/a#L2C0', 'file:///demo/a#L10-L9', 'file:///demo/a#L9007199254740992',
      'file:///demo/a#L1C9007199254740992', 'file:///demo/a#L1-L2C9007199254740992',
    ]) assert.equal(parseFileLinkUrl(url), null, url);
  });

  await test('Streamed file links rewrite across chunk boundaries and preserve Markdown code and images', () => {
    const link = '[doc](file:///C:/demo/a (1).txt#L10C5-L20C8)';
    const local = '[doc](./a%20%281%29.txt#L10-L20)';
    const span = String.fromCharCode(96);
    const fence = span.repeat(3);
    const safe = [
      [link, local],
      ['[nested [title]](file:///c:/demo/sub/../a%20(b(c)).txt#L1C2)', '[nested [title]](./a%20%28b%28c%29%29.txt#L1)'],
      ['[](file:///C:/demo/a%5Bb%5D.txt)', '[a\\[b\\].txt](./a%5Bb%5D.txt)'],
      ['[doc](file:///C:/demo2/a (1).txt#L2)', '[doc](C:/demo2/a%20%281%29.txt#L2)'],
      ['[doc](file:///D:/demo/a.txt#L7C8)', '[doc](D:/demo/a.txt#L7)'],
      ['[doc](file:///tmp/a%20b.txt#L2C1)', '[doc](/tmp/a%20b.txt#L2)'],
      ['[doc](file:///tmp/a%5Cb#L3)', span + 'doc:L3' + span],
      ['[doc](file:///tmp/\ud800#L3)', span + 'doc:L3' + span],
      ['[doc](https://example.test/a)', '[doc](https://example.test/a)'],
      ['[doc](file:///bad%zz)', '[doc](file:///bad%zz)'],
      ['\\' + link + ' !' + link + ' ' + link, '\\' + link + ' !' + link + ' ' + local],
      [span + link + span + ' ' + link, span + link + span + ' ' + local],
      [fence + link + fence + ' ' + link, fence + link + fence + ' ' + local],
      [span.repeat(2) + ' ' + span + link + span.repeat(2) + '\n' + link,
        span.repeat(2) + ' ' + span + link + span.repeat(2) + '\n' + local],
      ['  ' + fence + 'md\n' + link + '\n' + fence + ' word\n' + link + '\n' + fence + '\n' + link,
        '  ' + fence + 'md\n' + link + '\n' + fence + ' word\n' + link + '\n' + fence + '\n' + local],
      ['~~~md\r\n' + link + '\r\n~~~~\r\n' + link, '~~~md\r\n' + link + '\r\n~~~~\r\n' + local],
      ['[' + 'x'.repeat(520) + '](file:///C:/demo/over.txt) ' + link,
        '[' + 'x'.repeat(520) + '](file:///C:/demo/over.txt) ' + local],
      ['[unfinished](file:///C:/demo', '[unfinished](file:///C:/demo'],
    ];
    for (const [source, expected] of safe) {
      for (let i = 0; i <= source.length; i++) {
        const filter = createFileLinkStreamFilter({ rootCwd: '/c:\\DEMO' });
        assert.equal(filter.push(source.slice(0, i)) + filter.push(source.slice(i)) + filter.flush(), expected);
        assert.equal(filter.flush(), '');
      }
      const filter = createFileLinkStreamFilter({ rootCwd: 'c:/demo' });
      assert.equal([...source].map(filter.push).join('') + filter.flush(), expected);
    }
    const posix = createFileLinkStreamFilter({ rootCwd: '/workspace/demo' });
    assert.equal(posix.push('[x](file:///workspace/demo/code.js#L2)'), '[x](./code.js#L2)');
    const inside = '[source](file:///srv/project/src/main.js#L2)';
    const outside = '[passwd](file:///etc/passwd#L10-L20)';
    const sibling = '[sibling](file:///srv/project-old/file.txt)';
    const remoteSource = [inside, outside, sibling, span + outside + span, '!' + outside].join(' ');
    const remoteExpected = [inside, span + 'passwd:L10-L20' + span, span + 'sibling' + span, span + outside + span, '!' + outside].join(' ');
    for (let i = 0; i <= remoteSource.length; i++) {
      const remote = createFileLinkStreamFilter({ rootCwd: '/srv/project', isRemote: true });
      assert.equal(remote.push(remoteSource.slice(0, i)) + remote.push(remoteSource.slice(i)) + remote.flush(), remoteExpected);
    }
    assert.equal(createFileLinkStreamFilter({ isRemote: true }).push(outside), outside);
  });

  await test('Structured tool diffs keep exact counts, hunk anchors and bounded payloads', () => {
    const meta = { sessionId: 'session-demo', hostLabel: 'Example SSH', isRemote: false };
    const acp = buildAcpToolEvent({
      sessionUpdate: 'tool_call_update', toolCallId: 'change-a', status: 'completed',
      content: [
        { type: 'diff', path: '/D:\\demo\\a.txt', oldPath: '/D:/demo/was.txt', oldText: 'one\nsame\n', newText: 'same\ntwo\n' },
        { type: 'content', content: { type: 'text', text: 'Applied' } },
      ],
    }, meta);
    assert.equal(acp.sessionId, 'session-demo');
    assert.equal(acp.hostLabel, 'Example SSH');
    assert.equal(acp.isRemote, false);
    assert.equal(acp.name, undefined);
    assert.equal(acp.category, undefined);
    assert.equal(acp.target, 'D:/demo/a.txt');
    assert.equal(acp.output, 'Applied');
    assert.deepEqual(acp.diffs, [{
      path: 'D:/demo/a.txt', oldPath: 'D:/demo/was.txt', added: 1, removed: 1,
      unifiedDiff: '@@ -1,2 +1,2 @@\n-one\n same\n+two\n', truncated: false,
    }]);
    for (const key of ['CodeContent', 'Content', 'content']) {
      const write = buildAcpToolEvent({ kind: 'write', rawInput: { AbsolutePath: '/D:/demo/a.txt', [key]: 'one\n\n' } }, meta);
      assert.equal(write.target, 'D:/demo/a.txt');
      assert.equal(write.diffs[0].added, 2);
      assert.match(write.diffs[0].unifiedDiff, /^@@ -0,0 \+1,2 @@\n\+one\n\+\n$/);
    }
    const chunks = buildAcpToolEvent({ name: 'multi_replace_file_content', rawInput: {
      TargetFile: '/workspace/demo/a.txt', ReplacementChunks: [
        { TargetContent: 'a', ReplacementContent: 'b' }, { old_str: 'c', new_str: 'd' },
        { old_string: 'e', new_string: '' },
      ],
    } }, { ...meta, isRemote: true });
    assert.equal(chunks.isRemote, true);
    assert.deepEqual(chunks.diffs.map(({ added, removed }) => [added, removed]), [[1, 1], [1, 1], [0, 1]]);
    assert.equal(buildAcpToolEvent({ kind: 'edit', args: {
      path: '/workspace/demo/a.txt', old_string: '', new_string: 'a',
    } }).diffs[0].added, 1);

    const left = Array.from({ length: 8000 }, (_, i) => 'line ' + i);
    const right = [...left];
    right[10] = 'first change';
    right[7000] = 'second change';
    const patch = 'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -9,2 +11,2 @@\n---- literal\n++++ literal\n same\n';
    const codex = buildCodexToolEvent({ type: 'fileChange', changes: [
      { path: '/D:/demo/b.txt', oldText: left.join('\n'), newText: right.join('\n') },
      { filePath: '/D:/demo/c.txt', oldPath: '/D:/demo/old.txt', patch },
      { path: 'd.txt', diff: '@@ -4 +5 @@\n-before\n+after\n' },
      { path: 'e.txt', unifiedDiff: '@@ -1 +0,0 @@\n-old\n' },
    ] }, 'completed', meta);
    assert.equal(codex.target, 'D:/demo/b.txt, D:/demo/c.txt, d.txt +1');
    assert.equal(codex.sessionId, 'session-demo');
    assert.deepEqual(codex.diffs.map(({ added, removed }) => [added, removed]), [[2, 2], [1, 1], [1, 1], [0, 1]]);
    assert.equal(codex.diffs[1].oldPath, 'D:/demo/old.txt');
    assert.match(codex.diffs[0].unifiedDiff, /@@ -8,7 \+8,7 @@/);
    assert.match(codex.diffs[0].unifiedDiff, /@@ -6998,7 \+6998,7 @@/);
    assert.match(codex.diffs[1].unifiedDiff, /---- literal\n\+\+\+\+ literal/);
    assert.equal(buildCodexToolEvent({ type: 'imageView', path: '/D:/demo/img.png' }, 'started', meta).target, 'D:/demo/img.png');
    assert.equal(buildCodexToolEvent({ type: 'imageView', path: '/D:/demo/img.png' }, 'started', { isRemote: true }).target, '/D:/demo/img.png');

    const longChange = '+ok\n+' + 'x'.repeat(MAX_DIFF_FIELD_CHARS) + '\n+last\n';
    const input = [
      { path: 'long.txt', diff: '@@ -0,0 +1,3 @@\n' + longChange },
      ...Array.from({ length: MAX_DIFF_FILES + 2 }, (_, i) => ({
        path: 'file-' + i, newText: ('line '.repeat(15) + '\n').repeat(500),
      })),
    ];
    const bounded = buildCodexToolEvent({ type: 'fileChange', changes: input }).diffs;
    assert.equal(bounded.length, MAX_DIFF_FILES);
    assert.equal(bounded[0].added, 3);
    assert.equal(bounded[0].unifiedDiff, '@@ -0,0 +1,1 @@\n+ok\n');
    assert.equal(bounded[0].truncated, true);
    assert.equal(bounded[1].added, 500);
    assert.ok(bounded.every((diff) => diff.unifiedDiff.length <= MAX_DIFF_FIELD_CHARS));
    assert.ok(bounded.reduce((sum, diff) => sum + diff.unifiedDiff.length, 0) <= MAX_DIFF_TOTAL_CHARS);
    assert.equal(bounded.at(-1).truncated, true);
    const split = buildCodexToolEvent({
      type: 'fileChange', changes: [{ path: 'mass.txt', oldText: 'a\n'.repeat(320), newText: 'b\n'.repeat(320) }],
    }).diffs[0];
    assert.deepEqual([split.added, split.removed, split.truncated], [320, 320, false]);
    assert.ok(split.unifiedDiff.match(/^@@/gm).length > 1);
    for (const hunk of split.unifiedDiff.split(/^@@.*\n/m)) {
      assert.ok((hunk.match(/^[+\-]/gm) || []).length < 256);
    }
    const events = [];
    const tracker = createTurnToolTracker({}, { appendPluginRecord: (_session, _type, event) => events.push(event) });
    tracker.emit(acp);
    tracker.emit(acp);
    tracker.emit({ ...acp, diffs: chunks.diffs });
    assert.equal(events.length, 2);
  });

  await test('The preview origin guard handles DSH synthetic requests and declared reverse proxies', () => {
    const request = (headers, url = 'http://dsh.internal/api/agent-bridge/files/read') => new Request(url, { headers });
    const options = { argv: ['node', 'dsh', '--trusted-host=files.example.test:9443',
      '--public-url', 'https://dsh.example.test'], env: {} };
    const local = { origin: 'http://localhost:3080', host: 'localhost:3080', 'sec-fetch-site': 'same-origin' };
    const direct = (headers) => isSameOriginOrTrustedProxy(request(headers), options);
    assert.equal(direct(local), true);
    assert.equal(direct({ origin: 'http://[::1]:3080', host: '[::1]:3080' }), true);
    assert.equal(direct({ 'sec-fetch-site': 'none' }), true);
    assert.equal(direct({}), true);
    for (const site of ['same-site', 'cross-site', 'invalid', '']) assert.equal(direct({ ...local, 'sec-fetch-site': site }), false);
    assert.equal(direct({ 'sec-fetch-site': 'cross-site' }), false);
    for (const origin of ['null', '', 'file:///demo', 'http://localhost:3081', 'http://localhost:3080/path', 'https://example.test']) {
      assert.equal(direct({ ...local, origin }), false, origin);
    }
    assert.equal(direct({ origin: 'http://dsh.internal', host: 'dsh.internal' }), false);
    assert.equal(direct({ origin: local.origin }), false);
    assert.equal(direct({ ...local, forwarded: 'proto=http' }), false);
    assert.equal(direct({ ...local, 'x-forwarded-for': '127.0.0.1' }), false);
    assert.equal(direct({ ...local, 'x-forwarded-proto': 'http' }), false);
    assert.equal(isSameOriginOrTrustedProxy(request({ origin: local.origin }, local.origin + '/api'), options), true);
    assert.equal(isSameOriginOrTrustedProxy(request({ origin: 'https://localhost:3080' }, local.origin + '/api'), options), false);

    const proxy = { origin: 'https://dsh.example.test', host: '127.0.0.1:3080',
      'x-forwarded-host': 'dsh.example.test:443', 'x-forwarded-proto': 'https',
      forwarded: 'for=192.0.2.1;host="dsh.example.test:443";proto=https' };
    assert.equal(direct(proxy), true);
    assert.equal(direct({ origin: proxy.origin, host: 'dsh.example.test' }), true);
    assert.equal(direct({ origin: 'https://files.example.test:9443', host: 'files.example.test:9443' }), true);
    assert.equal(direct({ origin: 'http://dsh.example.test', host: 'dsh.example.test' }), false);
    for (const bad of [
      { host: 'example.test' }, { host: 'dsh.internal' }, { origin: 'https://dsh.example.test:8443' },
      { 'x-forwarded-host': 'example.test' }, { 'x-forwarded-host': 'dsh.example.test, example.test' },
      { 'x-forwarded-host': '' }, { 'x-forwarded-proto': 'http' },
      { forwarded: 'host=dsh.example.test;proto=http' }, { forwarded: 'host=example.test;proto=https' },
      { forwarded: 'host=dsh.example.test;host=dsh.example.test;proto=https' },
      { forwarded: 'for=192.0.2.1, for=192.0.2.2' }, { forwarded: '' },
    ]) assert.equal(direct({ ...proxy, ...bad }), false, JSON.stringify(bad));
  });

  await test('Preview decoding preserves UTF-8 boundaries and command capture drains bounded stdout', async () => {
    assert.equal(MAX_PREVIEW_BYTES, 131072);
    const bytes = Buffer.from('a\u00e9\nb');
    assert.deepEqual(decodeFilePreview(bytes, bytes.length), {
      content: 'a\u00e9\nb', size: 5, binary: false, truncated: false, totalLines: 2,
    });
    assert.deepEqual(decodeFilePreview(bytes, bytes.length, 2), {
      content: 'a', size: 5, binary: false, truncated: true, totalLines: 1,
    });
    assert.deepEqual(decodeFilePreview(Buffer.from('a\0b'), 3), { size: 3, binary: true, truncated: false, totalLines: 0 });
    assert.equal(decodeFilePreview(Buffer.alloc(0), 0).totalLines, 0);
    assert.equal(decodeFilePreview(Buffer.from('\n\n'), 2).totalLines, 2);
    assert.equal(decodeFilePreview(Buffer.concat([Buffer.alloc(8192, 65), Buffer.from([0])]), 8193).binary, false);
    const command = "process.stdout.write(Buffer.from([0xc3])); setTimeout(() => process.stdout.write(Buffer.from([0xa9, 65, 66])), 5);";
    const result = await runCommandCapture(process.execPath, ['-e', command]);
    assert.equal(result.code, 0);
    assert.equal(result.stdout, '\u00e9AB');
    assert.equal(result.stdoutOverflow, false);
    const bounded = await runCommandCapture(process.execPath, ['-e', command], { maxStdoutBytes: 3 });
    assert.equal(bounded.stdout, '\u00e9A');
    assert.equal(bounded.stdoutOverflow, true);
    const missing = await runCommandCapture(path.join(tmpRoot, 'missing-executable'), []);
    assert.equal(missing.spawnError.code, 'ENOENT');
  });

  await test('SSH preview runs the POSIX reader against sealed file fixtures and checks the wire format', async () => {
    const root = path.join(tmpRoot, 'preview-workspace');
    const outside = path.join(tmpRoot, 'preview-outside');
    fs.mkdirSync(root);
    fs.mkdirSync(outside);
    const filename = "a file ' (1).txt";
    fs.writeFileSync(path.join(root, filename), 'one\ntwo\n');
    fs.writeFileSync(path.join(root, 'binary'), Buffer.from([65, 0, 66]));
    fs.writeFileSync(path.join(root, 'large'), 'a'.repeat(MAX_PREVIEW_BYTES - 1) + '\u00e9\n');
    fs.writeFileSync(path.join(root, 'empty'), '');
    fs.writeFileSync(path.join(outside, 'private.txt'), 'synthetic outside data');
    fs.symlinkSync(outside, path.join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
    if (process.platform !== 'win32') fs.symlinkSync(filename, path.join(root, 'alias'));
    const gitExec = process.platform === 'win32' ? execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim() : '';
    const shell = gitExec ? path.resolve(gitExec, '../../..', 'bin/sh.exe') : 'sh';
    const toPosix = (value) => process.platform === 'win32'
      ? value.replace(/^([a-z]):\\/i, (_, drive) => '/' + drive.toLowerCase() + '/').replaceAll('\\', '/')
      : value;
    const spawn = childProcess.spawn;
    let wire;
    const replacement = mock.method(childProcess, 'spawn', (command, args, options) => {
      assert.equal(command, 'ssh');
      assert.ok(args.includes('example.test'));
      assert.match(args.at(-1), /^sh -c /);
      assert.match(args.at(-1), /\/proc\/\$\$\/fd\/3/);
      return wire === undefined
        ? spawn(shell, ['-c', args.at(-1)], options)
        : spawn(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', wire], options);
    });
    syncBuiltinESMExports();
    try {
      const runner = new HostRunner();
      const params = { host: { type: 'ssh', sshTarget: 'example.test' }, rootCwd: toPosix(root) };
      const read = (remotePath, rest) => runner.readRemoteFile({ ...params, remotePath, ...rest });
      assert.deepEqual(await read(filename), { content: 'one\ntwo\n', totalLines: 2, truncated: false, binary: false, size: 8 });
      assert.equal((await read(toPosix(path.join(root, filename)))).content, 'one\ntwo\n');
      assert.equal((await read('empty')).totalLines, 0);
      assert.equal((await read('binary')).binary, true);
      assert.deepEqual(await read('large'), {
        content: 'a'.repeat(MAX_PREVIEW_BYTES - 1), size: MAX_PREVIEW_BYTES + 2,
        binary: false, truncated: true, totalLines: 1,
      });
      await assert.rejects(read('escape/private.txt'), { code: 'OUTSIDE_WORKSPACE' });
      await assert.rejects(read(toPosix(path.join(outside, 'private.txt'))), { code: 'OUTSIDE_WORKSPACE' });
      await assert.rejects(read('missing'), { code: 'NOT_FOUND' });
      await assert.rejects(read(filename, { rootCwd: toPosix(path.join(root, 'absent')) }), { code: 'ROOT_NOT_FOUND' });
      if (process.platform !== 'win32') await assert.rejects(read('alias'), { code: 'NOT_FOUND' });
      const sshCalls = replacement.mock.callCount();
      await assert.rejects(read(filename, { host: { type: 'local' } }), /SSH host required/);
      await assert.rejects(read('//example.test/share'), /Invalid remote path/);
      assert.equal(replacement.mock.callCount(), sshCalls);
      wire = 'Welcome to Ubuntu 24.04\nLast login: Mon Dec 1\nDSH_FILE_V1 1\nYQ==\n';
      assert.deepEqual(await read(filename), { content: 'a', totalLines: 1, truncated: false, binary: false, size: 1 });
      for (wire of ['bannerDSH_FILE_V1 1\nYQ==\n', 'DSH_FILE_V1 1\nYR==\n', 'DSH_FILE_V1 2\nYQ==\n',
        'DSH_FILE_V1 1\nYQ===\n', 'DSH_FILE_V1 1\nY Q==\n', 'DSH_FILE_V1 1\nYQ==\nextra', 'DSH_FILE_V1 9007199254740992\nYQ==']) {
        await assert.rejects(read(filename), /Invalid remote preview response/);
      }
      wire = 'DSH_FILE_V1 500\n' + 'AA=='.repeat(100);
      await assert.rejects(read(filename, { maxBytes: 1 }), /Remote file read failed/);
    } finally {
      replacement.mock.restore();
      syncBuiltinESMExports();
    }
  });

  await test('The file-read route authorizes only the linked SSH workspace and maps preview results', async () => {
    const dataDir = path.join(tmpRoot, 'preview-api');
    const seed = new BridgeStore({ dataDir });
    const host = seed.upsertHost({ type: 'ssh', name: 'Example SSH', sshTarget: 'example.test', platform: 'linux/x64' });
    const cwd = '/workspace/demo';
    const localAnchor = path.join(dataDir, 'demo-anchor');
    fs.mkdirSync(localAnchor);
    const mount = seed.addMountRecord({ id: 'mount-demo', hostId: host.id, remotePath: cwd, localAnchor });
    for (const id of ['session-live', 'session-stored']) seed.setLink(id, { engine: 'codex', hostId: host.id, cwd, mountId: mount.id });
    seed.setLink('session-stale', { engine: 'codex', hostId: host.id, cwd: '/workspace/other' });
    const agents = new Map(['session-live', 'session-stale', 'session-unlinked', 'session-local'].map((id) => [
      id, { session: { header: { cwd: id === 'session-local' ? tmpRoot : localAnchor } } },
    ]));
    let fetchPreview;
    const sessionPersistence = { stat: async (id) => id === 'session-stored' ? { header: { cwd: localAnchor } } : undefined };
    const plugin = mountTestPlugin(dataDir, { overrides: {
      agents,
      sessionPersistence,
      connection: { fetch: { register(route) {
        if (route.path.endsWith('/files/read')) {
          assert.deepEqual(route.methods, ['POST']);
          fetchPreview = route.fetch;
        }
        return () => {};
      } } },
    } });
    const reader = mock.method(HostRunner.prototype, 'readRemoteFile', async ({ host: remote, rootCwd, remotePath }) => {
      assert.equal(remote.id, host.id);
      assert.equal(rootCwd, cwd);
      const failures = { outside: 'OUTSIDE_WORKSPACE', root: 'ROOT_NOT_FOUND', missing: 'NOT_FOUND', error: 'ERROR' };
      if (failures[remotePath]) throw Object.assign(new Error('internal test failure'), { code: failures[remotePath] });
      if (remotePath === 'binary') return { binary: true, size: 3, totalLines: 0, truncated: false };
      return { content: 'ok\n', binary: false, size: 3, totalLines: 1, truncated: false };
    });
    try {
      const headers = { host: 'localhost:3080', origin: 'http://localhost:3080', 'content-type': 'application/json' };
      const request = (body, extra = {}, base = 'http://dsh.internal') => fetchPreview(new Request(base + '/api/agent-bridge/files/read', {
        method: 'POST', headers: { ...headers, ...extra },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }));
      const params = { sessionId: 'session-live', path: './code.txt', lineStart: 1, lineEnd: 3 };
      const originCases = [
        ['http://127.0.0.1:3080', { host: '127.0.0.1:3080', 'x-forwarded-for': '203.0.113.9' }],
        ['http://attacker.example:3080', { host: 'attacker.example:3080' }],
      ];
      for (const [origin, headers] of originCases) {
        const forbidden = await request(params, { ...headers, origin, 'sec-fetch-site': 'same-origin' }, origin);
        assert.equal(forbidden.status, 403, origin);
        assert.deepEqual(await forbidden.json(), { ok: false, errorKey: 'preview.error.origin' });
      }
      for (const [response, status] of [
        [await request(params, { 'sec-fetch-site': 'same-site' }), 403],
        [await request(params, { 'content-type': 'text/plain' }), 415],
        [await request('{ bad JSON'), 400],
        ...await Promise.all(['session-local', 'session-stale', 'session-unlinked', 'session-unknown'].map(async (id, i) =>
          [await request({ ...params, sessionId: id }), i === 3 ? 404 : 403])),
      ]) assert.equal(response.status, status);
      for (const invalid of [
        { sessionId: '../session-live' }, { path: '' }, { path: 123 }, { path: '\\\\example.test\\share' },
        { path: '/abc\n' }, { path: '/abc\r' }, { path: '/abc\0' }, { lineStart: 0 }, { lineStart: 1.5 },
        { lineStart: 5, lineEnd: 2 }, { lineStart: undefined }, { lineEnd: 9007199254740992 },
      ]) assert.equal((await request({ ...params, ...invalid })).status, 400);
      assert.equal(reader.mock.callCount(), 0);
      const response = await request(params);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await response.json(), {
        ok: true, isRemote: true, hostLabel: host.name, path: './code.txt', displayPath: './code.txt',
        binary: false, truncated: false, size: 3, totalLines: 1, content: 'ok\n', lineStart: 1, lineEnd: 3,
      });
      const binary = await (await request({ sessionId: 'session-stored', path: 'binary' })).json();
      assert.equal(binary.binary, true);
      assert.equal(Object.hasOwn(binary, 'content'), false);
      assert.equal(binary.lineStart, null);
      for (const [path, status, key] of [['outside', 403, 'outside'], ['root', 404, 'workspace'], ['missing', 404, 'missing'], ['error', 502, 'read']]) {
        const failure = await request({ ...params, path });
        assert.equal(failure.status, status);
        assert.deepEqual(await failure.json(), { ok: false, errorKey: 'preview.error.' + key });
      }
    } finally {
      reader.mock.restore();
      await plugin.cleanup();
    }
  });
}
