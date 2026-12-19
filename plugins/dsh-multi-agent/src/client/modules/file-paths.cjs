'use strict';

function normalizeDisplayPath(value, isRemote = false) {
  return !isRemote && typeof value === 'string' && /^\/[a-z]:[\\/]/i.test(value)
    ? value.slice(1).replace(/\\/g, '/')
    : value;
}

function parseFileLinkUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || /[\0\r\n]/.test(rawUrl)) return null;
  const match = rawUrl.match(/^file:\/\/(?:localhost)?(\/[^#?]*)(?:#(.*))?$/i);
  if (!match) return null;
  let decoded;
  try { decoded = decodeURIComponent(match[1]); } catch { return null; }
  if (/[\0\r\n]/.test(decoded) || /^[\\/]{2}/.test(decoded)) return null;

  let prefix = '/';
  if (/^\/[a-z]:[\\/]/i.test(decoded)) {
    if (decoded.slice(3).includes(':')) return null;
    prefix = decoded[1].toUpperCase() + ':/';
    decoded = decoded.slice(3).replace(/\\/g, '/');
  }
  const parts = [];
  for (const part of decoded.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }

  let lineStart = null;
  let lineEnd = null;
  if (match[2] !== undefined) {
    const fragment = match[2].match(/^L(\d+)(?:C(\d+))?(?:-L(\d+)(?:C(\d+))?)?$/);
    if (!fragment) return null;
    const valid = fragment.slice(1).every((part) => {
      const value = Number(part);
      return part === undefined || (Number.isSafeInteger(value) && value > 0);
    });
    if (!valid) return null;
    lineStart = Number(fragment[1]);
    lineEnd = fragment[3] === undefined ? null : Number(fragment[3]);
    if (lineEnd !== null && lineEnd < lineStart) return null;
  }
  return { path: prefix + parts.join('/'), lineStart, lineEnd };
}

module.exports = { normalizeDisplayPath, parseFileLinkUrl };
