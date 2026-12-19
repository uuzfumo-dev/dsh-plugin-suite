import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * OpenSSH ~/.ssh/config parser (zero dependencies, generic).
 * Follows OpenSSH first-match-wins semantics, supports `Include` directives
 * (with basic `*` wildcard matching and cycle protection), skips wildcard Host
 * patterns (`*`, `?`, `!`), and merges shared `Host` stanzas cleanly.
 */

function stripComment(line) {
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === '#' && !inQuotes) return line.slice(0, i);
  }
  return line;
}

function splitTokens(str) {
  const tokens = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && /\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function parseDirective(rawLine) {
  const cleaned = stripComment(rawLine).trim();
  if (!cleaned) return null;
  // OpenSSH supports either `Key Value` or `Key=Value`
  const match = cleaned.match(/^([A-Za-z][A-Za-z0-9_-]*)(?:\s*=\s*|\s+)(.*)$/);
  if (!match) return null;
  return {
    key: match[1].toLowerCase(),
    rawValue: match[2].trim(),
  };
}

function isConcreteHostPattern(pattern) {
  if (!pattern) return false;
  if (pattern.startsWith('!')) return false;
  if (/[*?]/.test(pattern)) return false;
  return true;
}

function wildcardMatch(pattern, value) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i').test(value);
}

function hostMatchesPatterns(alias, patterns) {
  let matched = false;
  for (const pat of patterns) {
    if (!pat) continue;
    if (pat.startsWith('!')) {
      if (wildcardMatch(pat.slice(1), alias)) return false;
    } else if (wildcardMatch(pat, alias)) {
      matched = true;
    }
  }
  return matched;
}

function expandIncludePaths(pattern, sshDir, homeDir) {
  let target = pattern.trim();
  if (!target) return [];
  if (target === '~') target = homeDir;
  else if (target.startsWith('~/') || target.startsWith('~\\')) {
    target = path.join(homeDir, target.slice(2));
  } else if (!path.isAbsolute(target)) {
    target = path.join(sshDir, target);
  }

  if (!target.includes('*') && !target.includes('?')) {
    return fs.existsSync(target) && fs.statSync(target).isFile() ? [target] : [];
  }

  const dir = path.dirname(target);
  const basePattern = path.basename(target);
  if (!fs.existsSync(dir)) return [];
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((ent) => ent.isFile() && wildcardMatch(basePattern, ent.name))
      .map((ent) => path.join(dir, ent.name))
      .sort();
  } catch {
    return [];
  }
}

function parseFileBlocks(filePath, sshDir, homeDir, visited, blocks) {
  let resolved;
  try {
    resolved = fs.realpathSync(filePath);
  } catch {
    return;
  }
  if (visited.has(resolved)) return;
  visited.add(resolved);

  let text;
  try {
    text = fs.readFileSync(resolved, 'utf8');
  } catch {
    return;
  }

  parseTextBlocks(text, {
    sshDir,
    homeDir,
    visited,
    blocks,
    sourceFile: resolved,
    allowIncludes: true,
  });
}

function parseTextBlocks(text, { sshDir, homeDir, visited, blocks, sourceFile = null, allowIncludes = false }) {
  let current = null;
  const lines = String(text || '').split(/\r?\n/);

  for (const line of lines) {
    const dir = parseDirective(line);
    if (!dir) continue;

    if (dir.key === 'include' && allowIncludes) {
      for (const tok of splitTokens(dir.rawValue)) {
        for (const incPath of expandIncludePaths(tok, sshDir, homeDir)) {
          parseFileBlocks(incPath, sshDir, homeDir, visited, blocks);
        }
      }
      continue;
    }

    if (dir.key === 'match') {
      // Stop applying subsequent directives to the previous Host block
      current = null;
      continue;
    }

    if (dir.key === 'host') {
      const patterns = splitTokens(dir.rawValue);
      current = {
        patterns,
        options: {},
        sourceFile,
      };
      blocks.push(current);
      continue;
    }

    if (!current) continue;

    // First-match-wins within a block as well
    if (dir.key === 'identityfile') {
      if (!current.options.identityFiles) current.options.identityFiles = [];
      const val = splitTokens(dir.rawValue)[0] || dir.rawValue;
      if (val) current.options.identityFiles.push(val);
    } else if (!(dir.key in current.options)) {
      const unquoted = dir.rawValue.replace(/^"(.*)"$/, '$1');
      current.options[dir.key] = unquoted;
    }
  }
}

const KNOWN_GIT_HOSTS = new Set([
  'github.com',
  'ssh.github.com',
  'gitlab.com',
  'bitbucket.org',
  'gitee.com',
  'codeberg.org',
]);

/**
 * Parse raw OpenSSH config text into structured host entries.
 * Pure function (suitable for unit tests without touching filesystem).
 */
export function parseSshConfigText(text) {
  const blocks = [];
  parseTextBlocks(text, { sshDir: '', homeDir: '', visited: new Set(), blocks, allowIncludes: false });
  return summarizeBlocks(blocks);
}

function summarizeBlocks(blocks) {
  // Collect candidate concrete aliases in order of first dedicated/concrete appearance.
  // If a `Host` line lists multiple aliases with the same options (e.g. `Host Box box`),
  // prefer the first canonical casing and collapse case-only duplicates.
  const aliasOrder = [];
  const seenLower = new Set();

  // First pass: look at blocks with concrete patterns.
  // Note: shared group lines like `Host a b c d` often appear at the top to apply common defaults,
  // followed by dedicated `Host a`, `Host b` stanzas. Collecting in order preserves top-to-bottom order
  // and still merges all matching blocks per OpenSSH rules.
  for (const block of blocks) {
    const concrete = block.patterns.filter(isConcreteHostPattern);
    if (concrete.length === 0) continue;

    // If this block is a single-host stanza with aliases like `Host Foo foo` or `Host mybox 10.0.0.5`,
    // keep only the first non-IP primary alias if the other is just a case variant of it.
    for (let i = 0; i < concrete.length; i++) {
      const alias = concrete[i];
      const lower = alias.toLowerCase();
      if (seenLower.has(lower)) continue;
      // If a later token in a 2-token dedicated block is a pure IPv4 and earlier token is a friendly name,
      // skip duplicating the raw IP as a separate entry.
      if (i > 0 && block.patterns.length === 2 && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(alias)) {
        continue;
      }
      seenLower.add(lower);
      aliasOrder.push(alias);
    }
  }

  const hosts = [];
  for (const alias of aliasOrder) {
    const merged = {};
    const identityFiles = [];
    for (const block of blocks) {
      if (!hostMatchesPatterns(alias, block.patterns)) continue;
      for (const [k, v] of Object.entries(block.options)) {
        if (k === 'identityFiles') {
          identityFiles.push(...v);
        } else if (!(k in merged)) {
          merged[k] = v;
        }
      }
    }

    const hostName = merged.hostname || '';
    const user = merged.user || '';
    const port = merged.port ? Number(merged.port) || merged.port : null;
    const proxyJump = merged.proxyjump || '';
    const isGitHost =
      KNOWN_GIT_HOSTS.has(alias.toLowerCase()) ||
      KNOWN_GIT_HOSTS.has(hostName.toLowerCase());

    const endpoint = [
      user ? `${user}@` : '',
      hostName || alias,
      port && String(port) !== '22' ? `:${port}` : '',
    ].join('');

    hosts.push({
      alias,
      hostName,
      user,
      port,
      proxyJump,
      hasIdentityFile: identityFiles.length > 0,
      isGitHost,
      endpoint,
    });
  }

  // Sort compute hosts ahead of well-known git-only hosts while preserving original order within each group
  hosts.sort((a, b) => Number(a.isGitHost) - Number(b.isGitHost));
  return hosts;
}

/**
 * Read the local user's `~/.ssh/config` (including any `Include` files) and return
 * selectable SSH host entries.
 */
export function listSshConfigHosts({ sshConfigPath = null, homeDir = os.homedir() } = {}) {
  const sshDir = path.join(homeDir, '.ssh');
  const mainConfig = sshConfigPath || path.join(sshDir, 'config');
  if (!fs.existsSync(mainConfig)) {
    return { configPath: mainConfig, exists: false, hosts: [] };
  }
  const blocks = [];
  const visited = new Set();
  parseFileBlocks(mainConfig, sshDir, homeDir, visited, blocks);
  return {
    configPath: mainConfig,
    exists: true,
    hosts: summarizeBlocks(blocks),
  };
}
