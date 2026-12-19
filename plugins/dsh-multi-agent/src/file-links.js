import path from 'node:path';
import filePaths from './client/modules/file-paths.cjs';

export const { parseFileLinkUrl } = filePaths;
const { normalizeDisplayPath } = filePaths;
const MAX_LINK_CHARS = 512;

function encodePathSegments(value, windows = false) {
  return value.split('/').map((part, index) => windows && index === 0
    ? part
    : encodeURIComponent(part).replace(/\(/g, '%28').replace(/\)/g, '%29')).join('/');
}

function inlineCode(content) {
  const delimiter = '`'.repeat(1 + Math.max(0, ...(content.match(/`+/g) || []).map((run) => run.length)));
  const pad = /^`|`$/.test(content) || (/^ | $/.test(content) && /\S/.test(content)) ? ' ' : '';
  return delimiter + pad + content + pad + delimiter;
}

function rewriteLink(source, labelEnd, root, isRemote) {
  const ref = parseFileLinkUrl(source.slice(labelEnd + 2, -1));
  if (!ref) return source;
  const windows = /^[a-z]:\//i.test(ref.path);
  const paths = windows ? path.win32 : path.posix;
  const basename = paths.basename(ref.path) || ref.path;
  const labelText = source.slice(1, labelEnd);
  const suffix = ref.lineStart ? `#L${ref.lineStart}${ref.lineEnd ? `-L${ref.lineEnd}` : ''}` : '';
  const relative = paths.isAbsolute(root) && windows === /^[a-z]:[\\/]/i.test(root)
    ? paths.relative(root, ref.path) : null;
  const inside = Boolean(relative) && relative !== '..' && !relative.startsWith('..' + paths.sep)
    && !paths.isAbsolute(relative);
  if (isRemote) {
    return inside ? source : inlineCode((labelText || basename) + (suffix ? ':' + suffix.slice(1) : ''));
  }
  const label = labelText || basename.replace(/[\\[\]`*_]/g, '\\$&');
  try {
    if (!windows && ref.path.includes('\\')) throw new URIError('Literal POSIX backslash');
    if (inside) {
      const href = windows ? relative.replace(/\\/g, '/') : relative;
      return `[${label}](./${encodePathSegments(href)}${suffix})`;
    }
    return `[${label}](${encodePathSegments(ref.path, windows)}${suffix})`;
  } catch {
    return inlineCode(label + (ref.lineStart ? `:L${ref.lineStart}` : ''));
  }
}

export function createFileLinkStreamFilter({ rootCwd = '', isRemote = false } = {}) {
  if (isRemote && !rootCwd) return { push: (chunk) => chunk, flush: () => '' };
  const root = normalizeDisplayPath(rootCwd);
  let candidate = null;
  let run = null;
  let fence = null;
  let openingFence = false;
  let closingFence = false;
  let inlineTicks = 0;
  let indent = 0;
  let escaped = false;
  let bang = false;

  function endRun() {
    if (!run) return;
    const { char, count, atStart } = run;
    run = null;
    if (fence) {
      closingFence = atStart && char === fence.char && count >= fence.count;
    } else if (atStart && count >= 3 && !inlineTicks) {
      fence = { char, count };
      openingFence = true;
    } else if (char === '`' && (!inlineTicks || inlineTicks === count)) {
      inlineTicks = inlineTicks ? 0 : count;
    }
  }

  function push(chunk) {
    let output = '';
    for (const char of chunk) {
      if (run && char === run.char) {
        run.count++;
        output += char;
        continue;
      }
      endRun();

      const atStart = indent <= 3;
      indent = char === '\n' ? 0 : (atStart && char === ' ' ? indent + 1 : 4);
      if (openingFence && fence?.char === '`' && char === '`') {
        // A backtick fence's info string cannot contain a backtick.
        inlineTicks = fence.count;
        fence = null;
        openingFence = false;
      }
      if (fence) {
        if (char === '\n') {
          if (closingFence) fence = null;
          openingFence = false;
          closingFence = false;
        } else if (!/[ \t\r]/.test(char)) closingFence = false;
        if (fence && atStart && char === fence.char) run = { char, count: 1, atStart };
        output += char;
        continue;
      }

      if (candidate) {
        const c = candidate;
        if ((c.stage === 'afterLabel' && char !== '(') || /[\r\n]/.test(char)) {
          output += c.text;
          candidate = null;
        } else {
          if (c.text.length + char.length > MAX_LINK_CHARS) {
            output += c.text;
            c.text = '';
            c.passthrough = true;
          }
          if (c.passthrough) output += char;
          else c.text += char;
          let complete = false;
          if (c.stage === 'afterLabel') {
            c.stage = 'url';
            c.depth = 1;
          } else if (!c.escaped) {
            if (c.stage === 'label' && char === '[') c.depth++;
            if (c.stage === 'label' && char === ']' && --c.depth === 0) {
              c.stage = 'afterLabel';
              c.labelEnd = c.text.length - 1;
            }
            if (c.stage === 'url' && char === '(') c.depth++;
            if (c.stage === 'url' && char === ')' && --c.depth === 0) complete = true;
          }
          c.escaped = !c.escaped && char === '\\';
          if (complete) {
            if (!c.passthrough) output += c.skip ? c.text : rewriteLink(c.text, c.labelEnd, root, isRemote);
            candidate = null;
          }
          continue;
        }
      }

      if ((char === '`' && (!escaped || inlineTicks)) || (char === '~' && atStart && !inlineTicks)) {
        run = { char, count: 1, atStart };
      }
      if (char === '[' && !inlineTicks) {
        candidate = { text: '[', stage: 'label', depth: 1, skip: escaped || bang };
      } else {
        output += char;
      }
      bang = char === '!' && !escaped;
      escaped = !escaped && char === '\\' && !inlineTicks;
    }
    return output;
  }

  function flush() {
    const pending = candidate?.text || '';
    candidate = run = fence = null;
    openingFence = closingFence = escaped = bang = false;
    indent = inlineTicks = 0;
    return pending;
  }

  return { push, flush };
}
