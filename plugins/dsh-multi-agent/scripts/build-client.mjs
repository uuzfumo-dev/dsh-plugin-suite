#!/usr/bin/env node
/**
 * Zero-dependency deterministic bundler for DSH client UI modules.
 *
 * Wraps `src/client/modules/*.cjs` verbatim into a single
 * `window.__ModuleLoader__.load({ id: 'dsh-multi-agent', ... })` bundle at
 * `src/client/settings-ui.js` (keeping `"./client"` 100% compatible with DSH
 * Web & Desktop without requiring esbuild or any npm install).
 *
 * Usage:
 *   node scripts/build-client.mjs          # rebuild src/client/settings-ui.js
 *   node scripts/build-client.mjs --check  # exit 1 if bundle is out of date
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '..');
export const CLIENT_MODULES_DIR = path.join(REPO_ROOT, 'src', 'client', 'modules');
export const CLIENT_BUNDLE_PATH = path.join(REPO_ROOT, 'src', 'client', 'settings-ui.js');
const PACKAGE_NAME = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).name;

export const CLIENT_MODULE_FILES = [
  'file-paths.cjs',
  'file-preview.cjs',
  'styles.cjs',
  'api.cjs',
  'i18n.cjs',
  'icons.cjs',
  'native-menu-select.cjs',
  'hosts-ui.cjs',
  'remote-browser.cjs',
  'mounts-section.cjs',
  'settings-section.cjs',
  'directory-modal.cjs',
  'btw-dock.cjs',
  'tool-rows.cjs',
  'entry.cjs',
];

function indentBlock(source, spaces = 6) {
  const pad = ' '.repeat(spaces);
  return source
    .replace(/\r\n/g, '\n')
    .replace(/\n+$/, '')
    .split('\n')
    .map((line) => (line.length > 0 ? pad + line : ''))
    .join('\n');
}

export function buildClientBundleSource({
  modulesDir = CLIENT_MODULES_DIR,
  moduleFiles = CLIENT_MODULE_FILES,
} = {}) {
  const parts = [];
  parts.push('// GENERATED FILE — DO NOT EDIT DIRECTLY.');
  parts.push('// Source modules: src/client/modules/*.cjs');
  parts.push('// Rebuild with:   node scripts/build-client.mjs');
  parts.push('');
  parts.push('window.__ModuleLoader__.load({');
  parts.push(`  id: ${JSON.stringify(PACKAGE_NAME)},`);
  parts.push('  factory: (hostRequire) => {');
  parts.push('    const __modules = Object.create(null);');
  parts.push('    const __cache = Object.create(null);');
  parts.push('');
  parts.push('    function __resolveLocalId(id) {');
  parts.push("      if (typeof id !== 'string' || !id.startsWith('./')) return null;");
  parts.push("      if (__modules[id]) return id;");
  parts.push("      if (!id.endsWith('.cjs') && __modules[id + '.cjs']) return id + '.cjs';");
  parts.push('      return null;');
  parts.push('    }');
  parts.push('');
  parts.push('    function __localRequire(id) {');
  parts.push('      const localId = __resolveLocalId(id);');
  parts.push('      if (!localId) return hostRequire(id);');
  parts.push('      if (__cache[localId]) return __cache[localId].exports;');
  parts.push('      const mod = { exports: {} };');
  parts.push('      __cache[localId] = mod;');
  parts.push('      __modules[localId](__localRequire, mod, mod.exports);');
  parts.push('      return mod.exports;');
  parts.push('    }');
  parts.push('');

  for (const filename of moduleFiles) {
    const fullPath = path.join(modulesDir, filename);
    const raw = fs.readFileSync(fullPath, 'utf8');
    const modKey = `./${filename}`;
    parts.push(`    // --- module: ${modKey} ---`);
    parts.push(`    __modules[${JSON.stringify(modKey)}] = function (require, module, exports) {`);
    parts.push(indentBlock(raw, 6));
    parts.push('    };');
    parts.push('');
  }

  parts.push("    const entry = __localRequire('./entry.cjs');");
  parts.push('    const exports = {};');
  parts.push("    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });");
  parts.push('    exports.inject = entry.inject;');
  parts.push('    exports.apply = entry.apply;');
  parts.push('    return exports;');
  parts.push('  },');
  parts.push('});');
  parts.push('');

  return parts.join('\n');
}

export function runBuildClient({ checkOnly = false } = {}) {
  const built = buildClientBundleSource();
  if (checkOnly) {
    const current = fs.existsSync(CLIENT_BUNDLE_PATH)
      ? fs.readFileSync(CLIENT_BUNDLE_PATH, 'utf8').replace(/\r\n/g, '\n')
      : '';
    if (current !== built) {
      return { ok: false, outOfDate: true, bytes: built.length, path: CLIENT_BUNDLE_PATH };
    }
    return { ok: true, outOfDate: false, bytes: built.length, path: CLIENT_BUNDLE_PATH };
  }
  fs.writeFileSync(CLIENT_BUNDLE_PATH, built, 'utf8');
  return { ok: true, wrote: true, bytes: built.length, path: CLIENT_BUNDLE_PATH };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const checkOnly = process.argv.includes('--check');
  const res = runBuildClient({ checkOnly });
  if (!res.ok) {
    console.error('[build-client] src/client/settings-ui.js is out of date with src/client/modules/*.cjs. Run `npm run build:client`.');
    process.exit(1);
  }
  const lines = fs.readFileSync(CLIENT_BUNDLE_PATH, 'utf8').split('\n').length;
  console.log(
    checkOnly
      ? `[build-client] OK (up to date, ${lines} lines, ${res.bytes} bytes)`
      : `[build-client] Built src/client/settings-ui.js (${CLIENT_MODULE_FILES.length} modules, ${lines} lines, ${res.bytes} bytes)`
  );
}
