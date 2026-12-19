import crypto from 'node:crypto';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { buildSshBaseArgs, posixPathExpr, shellQuote } from './host-runner.js';

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

export const MAX_IMAGES_PER_TURN = 8;
export const MAX_IMAGE_BYTES_EACH = 8 * 1024 * 1024;
export const MAX_TOTAL_IMAGE_BYTES = 24 * 1024 * 1024;
export const MAX_FILES_PER_TURN = 8;
export const MAX_REMOTE_SYNC_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_REMOTE_SYNC_TOTAL_BYTES = 32 * 1024 * 1024;
const REMOTE_SYNC_TIMEOUT_MS = 45000;

export function sanitizeAttachmentFilename(rawName = '', attachmentId = '') {
  const base = String(rawName || '')
    .replace(/\\/g, '/')
    .split('/')
    .pop() || 'attachment';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\.\.+/g, '.')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^[._-]+/, '')
    .slice(0, 80);
  const safeBase = cleaned || 'attachment';
  const hashSource = String(attachmentId || `${rawName}:${Date.now()}`);
  const hexMatch = hashSource.match(/sha256:([a-f0-9]{8,})/i);
  const prefix = hexMatch
    ? hexMatch[1].slice(0, 8).toLowerCase()
    : crypto.createHash('sha256').update(hashSource).digest('hex').slice(0, 8);
  return `${prefix}_${safeBase}`;
}

export function sanitizeSessionSlug(sessionId = '') {
  const cleaned = String(sessionId || 'session')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^[._-]+/, '')
    .slice(0, 48);
  return cleaned || 'session';
}

/**
 * Extract the latest trailing user turn's text, image blocks, and file blocks
 * from DSH `options.messages` (matching `extractLatestUserPrompt` semantics).
 */
export function extractLatestUserTurnBlocks(messages = []) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { text: '', imageBlocks: [], fileBlocks: [] };
  }

  let lastAssistantIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'assistant') {
      lastAssistantIdx = i;
      break;
    }
  }

  const collectFrom = (slice) => {
    const textParts = [];
    const imageBlocks = [];
    const fileBlocks = [];
    for (const m of slice) {
      if (m?.role !== 'user') continue;
      const srcKind = String(m.source?.kind || '');
      if (srcKind === 'runtime-context' || srcKind.startsWith('plugin:')) continue;
      if (typeof m.content === 'string') {
        if (m.content.trim()) textParts.push(m.content);
        continue;
      }
      if (!Array.isArray(m.content)) continue;
      for (const block of m.content) {
        if (!block || typeof block !== 'object') continue;
        if (block.type === 'text' && typeof block.text === 'string' && block.text) {
          textParts.push(block.text);
        } else if (block.type === 'image') {
          imageBlocks.push(block);
        } else if (block.type === 'file') {
          fileBlocks.push(block);
        }
      }
    }
    return {
      text: textParts.join('\n\n'),
      imageBlocks,
      fileBlocks,
    };
  };

  const trailing = collectFrom(messages.slice(lastAssistantIdx + 1));
  if (trailing.text || trailing.imageBlocks.length > 0 || trailing.fileBlocks.length > 0) {
    return trailing;
  }

  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const srcKind = String(m?.source?.kind || '');
    if (m?.role === 'user' && srcKind !== 'runtime-context' && !srcKind.startsWith('plugin:')) {
      const fallback = collectFrom([m]);
      if (fallback.text || fallback.imageBlocks.length > 0 || fallback.fileBlocks.length > 0) {
        return fallback;
      }
    }
  }
  return { text: '', imageBlocks: [], fileBlocks: [] };
}

async function readStoredImageBytes(attachments, block, signal) {
  const ref = block?.attachment;
  if (ref && attachments) {
    if (typeof attachments.readImageRequest === 'function') {
      try {
        const w = Math.max(1, Math.min(Number(ref.width || 2048), 2048));
        const h = Math.max(1, Math.min(Number(ref.height || 2048), 2048));
        const version = await attachments.readImageRequest(
          ref,
          { width: w, height: h, maxBytes: Math.min(MAX_IMAGE_BYTES_EACH, 4 * 1024 * 1024) },
          signal
        );
        if (version?.data) {
          return {
            buffer: Buffer.from(version.data),
            mimeType: String(version.mediaType || ref.mediaType || 'image/png'),
            width: version.width || ref.width,
            height: version.height || ref.height,
          };
        }
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }

    if (typeof attachments.readImage === 'function') {
      try {
        const loaded = await attachments.readImage(ref, signal);
        if (loaded?.data) {
          return {
            buffer: Buffer.from(loaded.data),
            mimeType: String(loaded.ref?.mediaType || ref.mediaType || 'image/png'),
            width: loaded.ref?.width || ref.width,
            height: loaded.ref?.height || ref.height,
          };
        }
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }

    if (typeof attachments.imageHostPath === 'function') {
      try {
        const hostPath = attachments.imageHostPath(ref);
        if (hostPath) {
          const st = await fs.promises.stat(hostPath);
          if (st.size > MAX_IMAGE_BYTES_EACH) {
            throw new Error(`image exceeds ${Math.round(MAX_IMAGE_BYTES_EACH / 1024 / 1024)}MB limit`);
          }
          const buf = await fs.promises.readFile(hostPath);
          return {
            buffer: buf,
            mimeType: String(ref.mediaType || 'image/png'),
            width: ref.width,
            height: ref.height,
          };
        }
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }
  }

  if (typeof block?.data === 'string' && block.data.length > 0) {
    const buf = Buffer.from(block.data, 'base64');
    return {
      buffer: buf,
      mimeType: String(block.mediaType || block.mimeType || 'image/png'),
      width: block.width,
      height: block.height,
    };
  }

  return null;
}

async function readFileBytesBounded(attachments, ref, maxBytes, signal) {
  let hostPath = '';
  if (attachments && typeof attachments.fileHostPath === 'function') {
    try {
      hostPath = String(attachments.fileHostPath(ref) || '').trim();
    } catch {}
  }
  if (!hostPath && typeof ref?.path === 'string' && ref.path.trim()) {
    hostPath = ref.path.trim();
  }

  if (hostPath) {
    const st = await fs.promises.stat(hostPath);
    if (!st.isFile()) {
      throw new Error('attachment target is not a regular file');
    }
    if (st.size > maxBytes) {
      throw new Error(`file size (${st.size} bytes) exceeds SSH sync limit (${maxBytes} bytes)`);
    }
    const buf = await fs.promises.readFile(hostPath);
    return { buffer: buf, hostPath, bytes: buf.length };
  }

  if (attachments && typeof attachments.readFileStream === 'function') {
    const chunks = [];
    let total = 0;
    for await (const chunk of attachments.readFileStream(ref, signal)) {
      const buf = Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        throw new Error(`file size exceeds SSH sync limit (${maxBytes} bytes)`);
      }
      chunks.push(buf);
    }
    const merged = Buffer.concat(chunks, total);
    return { buffer: merged, hostPath: '', bytes: merged.length };
  }

  throw new Error('no readable file backend available');
}

/**
 * Build the POSIX shell script that stages one attachment file from stdin into
 * `<remoteAuthDir>/attachments/<sessionSlug>/<safeFile>` with `umask 077`,
 * symlink safety, atomic rename, and best-effort 24h stale cleanup.
 */
export function buildRemoteAttachmentSyncScript({ remoteAuthDir, sessionSlug, safeFilename }) {
  const authExpr = posixPathExpr(remoteAuthDir);
  const qSlug = shellQuote(sessionSlug);
  const qFile = shellQuote(safeFilename);
  return [
    'set -eu',
    `AUTH_DIR=${authExpr}`,
    'ATTACH_ROOT="$AUTH_DIR/attachments"',
    `DEST_DIR="$ATTACH_ROOT/"${qSlug}`,
    'umask 077',
    'mkdir -p "$DEST_DIR"',
    'find "$ATTACH_ROOT" -type f -mmin +1440 -delete 2>/dev/null || true',
    'find "$ATTACH_ROOT" -mindepth 1 -type d -empty -delete 2>/dev/null || true',
    `TARGET="$DEST_DIR/"${qFile}`,
    'if [ -L "$TARGET" ]; then rm -f "$TARGET"; fi',
    'TMP="${TARGET}.tmp.$$"',
    'cat > "$TMP"',
    'chmod 600 "$TMP" || true',
    'mv -f "$TMP" "$TARGET"',
    `printf '%s\\n' "$(cd "$DEST_DIR" && pwd)/"${qFile}`,
  ].join('\n');
}

export function syncBufferToRemoteSsh({
  host,
  remoteAuthDir,
  sessionSlug,
  safeFilename,
  buffer,
  signal = null,
  timeoutMs = REMOTE_SYNC_TIMEOUT_MS,
}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const sshArgs = buildSshBaseArgs(host);
    const script = buildRemoteAttachmentSyncScript({ remoteAuthDir, sessionSlug, safeFilename });
    const child = spawn('ssh', [...sshArgs, script], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(value);
    };

    const onAbort = () => {
      try { child.kill(); } catch {}
      finish(new Error('Aborted'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(new Error(`SSH attachment sync timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on('data', (c) => {
      stdout += c.toString('utf8');
    });
    child.stderr.on('data', (c) => {
      stderr += c.toString('utf8');
    });
    child.on('error', (err) => finish(err));
    child.on('close', (code) => {
      if (code === 0) {
        const lines = stdout.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const remotePath = lines[lines.length - 1] || '';
        if (!remotePath) {
          finish(new Error('SSH attachment sync completed without returning a remote path'));
          return;
        }
        finish(null, remotePath);
      } else {
        finish(new Error(`SSH attachment sync failed (exit ${code}): ${stderr.trim().slice(0, 300)}`));
      }
    });

    child.stdin.on('error', () => {});
    child.stdin.end(buffer);
  });
}

/**
 * Prepare the latest user turn's text, inline images (via DSH native `ctx.attachments`),
 * and non-image file attachment handles (local path or SSH remote synced path) for
 * both Antigravity ACP and Codex app-server.
 */
export async function prepareMainChatAttachments({
  ctx = null,
  messages = [],
  route = null,
  dshSessionId = '',
  authDir = '',
  signal = null,
  logger = console,
  syncRemoteFile = syncBufferToRemoteSsh,
} = {}) {
  const { text, imageBlocks, fileBlocks } = extractLatestUserTurnBlocks(messages);
  const attachments = (typeof ctx?.get === 'function' ? ctx.get('attachments') : ctx?.attachments) ?? null;

  const images = [];
  const notices = [];
  let totalImageBytes = 0;

  for (let i = 0; i < imageBlocks.length; i++) {
    const block = imageBlocks[i];
    const ref = block?.attachment;
    const label = ref?.name || (ref?.attachmentId ? String(ref.attachmentId).slice(0, 18) : `image-${i + 1}`);

    if (block?.offloaded === true) {
      let localHint = '';
      if (!route?.isRemote && ref && typeof attachments?.imageHostPath === 'function') {
        try {
          const p = attachments.imageHostPath(ref);
          if (p) localHint = ` (local normalized copy: "${p}")`;
        } catch {}
      }
      notices.push(`[Image omitted to fit context budget: "${label}"${localHint}]`);
      continue;
    }

    if (images.length >= MAX_IMAGES_PER_TURN) {
      notices.push(`[Image "${label}" skipped: exceeds per-turn limit of ${MAX_IMAGES_PER_TURN} images]`);
      continue;
    }

    try {
      const loaded = await readStoredImageBytes(attachments, block, signal);
      if (!loaded || !loaded.buffer || loaded.buffer.length === 0) {
        notices.push(`[Image "${label}" could not be read from DSH attachment store]`);
        continue;
      }
      const mime = String(loaded.mimeType || 'image/png').toLowerCase();
      if (!ALLOWED_IMAGE_MIME_TYPES.has(mime)) {
        notices.push(`[Image "${label}" skipped: unsupported MIME type "${mime}"]`);
        continue;
      }
      if (loaded.buffer.length > MAX_IMAGE_BYTES_EACH) {
        notices.push(`[Image "${label}" skipped: ${loaded.buffer.length} bytes exceeds ${Math.round(MAX_IMAGE_BYTES_EACH / 1024 / 1024)}MB per-image limit]`);
        continue;
      }
      if (totalImageBytes + loaded.buffer.length > MAX_TOTAL_IMAGE_BYTES) {
        notices.push(`[Image "${label}" skipped: exceeds ${Math.round(MAX_TOTAL_IMAGE_BYTES / 1024 / 1024)}MB aggregate per-turn image limit]`);
        continue;
      }
      totalImageBytes += loaded.buffer.length;
      images.push({
        mimeType: mime,
        data: loaded.buffer.toString('base64'),
        name: label,
        bytes: loaded.buffer.length,
        ...(loaded.width ? { width: loaded.width } : {}),
        ...(loaded.height ? { height: loaded.height } : {}),
        ...(ref?.attachmentId ? { attachmentId: String(ref.attachmentId) } : {}),
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      logger?.warn?.(`[dsh-agent-bridge] failed to prepare image attachment "${label}": ${err?.message || err}`);
      notices.push(`[Image "${label}" could not be loaded: ${err?.message || err}]`);
    }
  }

  let totalRemoteFileBytes = 0;
  const sessionSlug = sanitizeSessionSlug(dshSessionId);
  const cappedFiles = fileBlocks.slice(0, MAX_FILES_PER_TURN);
  if (fileBlocks.length > MAX_FILES_PER_TURN) {
    notices.push(`[${fileBlocks.length - MAX_FILES_PER_TURN} additional attached file(s) skipped: exceeds per-turn limit of ${MAX_FILES_PER_TURN}]`);
  }

  for (let i = 0; i < cappedFiles.length; i++) {
    const block = cappedFiles[i];
    const ref = block?.attachment || {};
    const name = String(ref.name || ref.path || `file-${i + 1}`);
    const digest = ref.attachmentId ? String(ref.attachmentId).slice(7, 15) : '';
    const sizeText = Number.isFinite(Number(ref.bytes)) ? `${ref.bytes} bytes` : '';
    const metaDesc = [sizeText, digest ? `sha256:${digest}` : ''].filter(Boolean).join(', ');
    const identity = metaDesc ? `File "${name}" (${metaDesc})` : `File "${name}"`;

    if (!route?.isRemote) {
      let hostPath = '';
      if (attachments && typeof attachments.fileHostPath === 'function') {
        try {
          hostPath = String(attachments.fileHostPath(ref) || '').trim();
        } catch {}
      }
      if (!hostPath && typeof ref.path === 'string' && ref.path.trim()) {
        hostPath = ref.path.trim();
      }
      if (hostPath) {
        notices.push(
          `[${identity}: verbatim read-only local copy saved at "${hostPath}". Read that path with your file tools when needed; copy to a writable path before modifying.]`
        );
      } else {
        notices.push(`[${identity} was attached, but no readable local path is available.]`);
      }
      continue;
    }

    // Remote SSH host: stream bounded file bytes directly into the host's isolated auth attachment cache
    if (!route?.host || !authDir) {
      notices.push(`[${identity} was attached, but remote SSH attachment staging directory is unavailable.]`);
      continue;
    }

    try {
      const remaining = MAX_REMOTE_SYNC_TOTAL_BYTES - totalRemoteFileBytes;
      const limitForFile = Math.min(MAX_REMOTE_SYNC_FILE_BYTES, Math.max(0, remaining));
      if (limitForFile <= 0) {
        notices.push(`[${identity} skipped for SSH sync: aggregate per-turn remote file limit (${Math.round(MAX_REMOTE_SYNC_TOTAL_BYTES / 1024 / 1024)}MB) reached.]`);
        continue;
      }
      const { buffer, bytes } = await readFileBytesBounded(attachments, ref, limitForFile, signal);
      totalRemoteFileBytes += bytes;
      const safeFilename = sanitizeAttachmentFilename(name, ref.attachmentId || '');
      const remotePath = await syncRemoteFile({
        host: route.host,
        remoteAuthDir: authDir,
        sessionSlug,
        safeFilename,
        buffer,
        signal,
      });
      notices.push(
        `[${identity}: synced read-only copy on remote host "${route.label || route.hostId}" at "${remotePath}". Read that path with your file tools when needed; copy to a writable path before modifying.]`
      );
    } catch (err) {
      if (signal?.aborted) throw err;
      logger?.warn?.(`[dsh-agent-bridge] SSH sync failed for attachment "${name}": ${err?.message || err}`);
      notices.push(`[${identity} could not be synced to remote host "${route.label || route.hostId}": ${err?.message || err}]`);
    }
  }

  let promptText = text.trim();
  if (notices.length > 0) {
    promptText = promptText ? `${promptText}\n\n${notices.join('\n')}` : notices.join('\n');
  }
  if (!promptText && images.length > 0) {
    promptText = '请查看我附带的图片并回应。';
  }

  return {
    promptText,
    images,
    notices,
    hasAttachments: images.length > 0 || fileBlocks.length > 0,
  };
}
