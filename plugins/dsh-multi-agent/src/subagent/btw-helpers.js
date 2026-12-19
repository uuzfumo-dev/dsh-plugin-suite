import crypto from 'node:crypto';

export function extractTextFromContentBlocks(blocks) {
  if (!Array.isArray(blocks)) return '';
  const parts = [];
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
      parts.push(b.text.trim());
    }
  }
  return parts.join('\n\n').trim();
}

const BTW_TARGET_ALIASES = new Map([
  ['codex', 'codex'],
  ['cx', 'codex'],
  ['deepseek', 'dsh'],
  ['dsh', 'dsh'],
  ['ds', 'dsh'],
  ['gemini', 'antigravity'],
  ['antigravity', 'antigravity'],
  ['ag', 'antigravity'],
]);

function matchHostOrMountToken(token, hosts = [], mounts = []) {
  const lower = String(token || '').trim().toLowerCase();
  if (!lower) return null;
  if (lower === 'local' || lower === '本机') {
    return { host: 'local', workspace: '' };
  }
  for (const m of mounts || []) {
    if (!m) continue;
    const mid = String(m.id || '').trim().toLowerCase();
    const mtitle = String(m.title || '').trim().toLowerCase();
    if ((mid && mid === lower) || (mtitle && mtitle === lower)) {
      return { host: m.hostId || '', workspace: m.id };
    }
  }
  for (const h of hosts || []) {
    if (!h) continue;
    const hid = String(h.id || '').trim().toLowerCase();
    const hname = String(h.name || '').trim().toLowerCase();
    const hssh = String(h.sshTarget || '').trim().toLowerCase();
    if ((hid && hid === lower) || (hname && hname === lower) || (hssh && hssh === lower)) {
      return { host: h.id, workspace: '' };
    }
  }
  return null;
}

/**
 * Parse `/btw [@codex | @deepseek | @gemini] [@<host-or-mount>] <question>` cleanly.
 * Only recognizes explicit engine aliases and configured host/mount selectors at the
 * start followed by whitespace or end-of-string, leaving file mentions like `@src/app.js ...` intact.
 */
export function parseBtwCommandInput(rawInput, { hosts = [], mounts = [] } = {}) {
  let rest = String(rawInput || '').trim();
  if (!rest) {
    return { target: '', explicitTarget: false, question: '' };
  }

  let target = '';
  let explicitTarget = false;
  let host = '';
  let workspace = '';
  let explicitHost = false;

  const hasHostCandidates = (Array.isArray(hosts) && hosts.length > 0) || (Array.isArray(mounts) && mounts.length > 0);

  for (let i = 0; i < 2; i++) {
    const m = rest.match(/^@([^\s]+)(?:\s+([\s\S]*))?$/);
    if (!m) break;
    const token = m[1];
    const remainder = String(m[2] || '').trim();
    const mappedEngine = !explicitTarget ? BTW_TARGET_ALIASES.get(token.toLowerCase()) : null;
    if (mappedEngine) {
      target = mappedEngine;
      explicitTarget = true;
      rest = remainder;
      continue;
    }
    if (!explicitHost && hasHostCandidates) {
      const matched = matchHostOrMountToken(token, hosts, mounts);
      if (matched) {
        host = matched.host;
        workspace = matched.workspace;
        explicitHost = true;
        rest = remainder;
        continue;
      }
    }
    break;
  }

  return {
    target,
    explicitTarget,
    ...(explicitHost ? { host, workspace, explicitHost: true } : {}),
    question: rest,
  };
}

export function makeBtwLabel({ target = '', explicitTarget = false, question = '', hostBadge = '', targetTag = '' } = {}) {
  const clean = String(question || '').replace(/\s+/g, ' ').trim();
  const shortQ = clean ? (clean.length > 36 ? `${clean.slice(0, 35)}…` : clean) : '旁路问';
  const tags = ['BTW'];
  if (explicitTarget && target) {
    const customTag = String(targetTag || '').trim();
    tags.push(customTag || (target === 'codex' ? 'Codex' : target === 'antigravity' ? 'Gemini' : 'DeepSeek'));
  }
  const cleanHost = String(hostBadge || '').trim();
  if (cleanHost) {
    tags.push(cleanHost);
  }
  return `[${tags.join(' · ')}] ${shortQ}`;
}

/**
 * Extract clean user/assistant turns from a DSH agent or raw session event log,
 * ignoring synthetic runtime-context and plugin context injections.
 */
export function extractSessionTurns(agent = null, rawEvents = null) {
  const turns = [];
  const pushFromMessage = (msg) => {
    if (!msg || typeof msg !== 'object') return;
    const role = msg.role;
    if (role !== 'user' && role !== 'assistant') return;
    const srcKind = String(msg.source?.kind || '');
    if (srcKind === 'runtime-context' || srcKind.startsWith('plugin:')) return;
    let txt = '';
    if (typeof msg.content === 'string') {
      txt = msg.content;
    } else if (Array.isArray(msg.content)) {
      txt = extractTextFromContentBlocks(msg.content);
    }
    txt = txt.trim();
    if (!txt) return;
    turns.push({ role, text: txt });
  };

  if (agent?.session) {
    try {
      const msgs = typeof agent.session.deriveMessages === 'function'
        ? agent.session.deriveMessages()
        : (typeof agent.session.messages === 'function' ? agent.session.messages() : null);
      if (Array.isArray(msgs)) {
        for (const m of msgs) pushFromMessage(m);
      }
    } catch {}
  }

  if (turns.length === 0) {
    const events = Array.isArray(rawEvents)
      ? rawEvents
      : (typeof agent?.session?.snapshotEvents === 'function'
          ? agent.session.snapshotEvents()
          : (Array.isArray(agent?.session?.log) ? agent.session.log : []));
    for (const ev of events || []) {
      if (!ev || !ev.data) continue;
      if (ev.type === 'user/message' || ev.type === 'assistant/message' || ev.type === 'message') {
        const msg = ev.data.message || ev.data;
        const role = msg.role || (ev.type === 'user/message' ? 'user' : ev.type === 'assistant/message' ? 'assistant' : '');
        pushFromMessage(role ? { ...msg, role } : msg);
      }
    }
  }

  return turns;
}

export function buildParentContextSnapshot(agent, { maxChars = 14000, startIndex = 0 } = {}) {
  const all = extractSessionTurns(agent);
  const slice = startIndex > 0 ? all.slice(startIndex) : all;
  if (slice.length === 0) return { text: '', totalTurns: all.length };
  const picked = [];
  let total = 0;
  for (let i = slice.length - 1; i >= 0; i--) {
    const t = slice[i];
    const piece = `[${t.role === 'user' ? 'User' : 'Assistant'}]\n${t.text.slice(0, 2000)}`;
    if (total + piece.length > maxChars && picked.length > 0) break;
    picked.unshift(piece);
    total += piece.length + 2;
  }
  return { text: picked.join('\n\n'), totalTurns: all.length };
}

/**
 * Format a `[BTW]` child session's Q&A into a crisp Markdown block ready to
 * insert into the parent conversation's composer or send directly as a follow-up.
 */
export function formatBtwBackMessage({
  label = '',
  turns = [],
  fallbackQuestion = '',
  fallbackAnswer = '',
  note = '',
  mode = 'latest',
} = {}) {
  const cleanLabel = String(label || '[BTW] 旁路对话').trim();
  const cleanNote = String(note || '').trim();
  const list = Array.isArray(turns) ? turns.filter((t) => t && t.text) : [];

  const blocks = [];
  blocks.push(`> **来自旁路对话「${cleanLabel}」的结论**：`);

  if (mode === 'full' && list.length > 0) {
    const body = list
      .map((t) => `**${t.role === 'user' ? '问' : '答'}**：\n${t.text}`)
      .join('\n\n---\n\n');
    blocks.push(body);
  } else {
    const firstUser = list.find((t) => t.role === 'user')?.text || String(fallbackQuestion || '').trim();
    const lastUser = [...list].reverse().find((t) => t.role === 'user')?.text || firstUser;
    const lastAssistant = [...list].reverse().find((t) => t.role === 'assistant')?.text || String(fallbackAnswer || '').trim();

    if (firstUser) {
      const qPreview = firstUser.length > 220 ? `${firstUser.slice(0, 219)}…` : firstUser;
      blocks[0] += `\n> 问题：${qPreview.replace(/\r?\n/g, ' ')}`;
    }
    if (lastUser && lastUser !== firstUser) {
      const followPreview = lastUser.length > 220 ? `${lastUser.slice(0, 219)}…` : lastUser;
      blocks[0] += `\n> 最新追问：${followPreview.replace(/\r?\n/g, ' ')}`;
    }
    if (lastAssistant) {
      blocks.push(lastAssistant);
    } else {
      blocks.push('（该旁路节点尚未生成最终回复）');
    }
  }

  if (cleanNote) {
    blocks.push(cleanNote);
  }

  return blocks.join('\n\n').trim();
}

export function createBridgeUserMessage(text) {
  return Object.freeze({
    id: crypto.randomUUID(),
    role: 'user',
    content: Object.freeze([{ type: 'text', text: String(text || '') }]),
    source: Object.freeze({ kind: 'user' }),
  });
}

export function sanitizeSubagentName(raw) {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  if (!cleaned || cleaned === 'lead' || !/^[a-z]/.test(cleaned)) {
    return undefined;
  }
  return cleaned;
}

export function makeSubagentLabel(target, label, prompt, hostBadge = '', targetTag = '') {
  const customTag = String(targetTag || '').trim();
  const tag = customTag || (target === 'codex' ? 'Codex' : target === 'antigravity' ? 'Antigravity' : 'DeepSeek');
  const cleanHost = String(hostBadge || '').trim();
  const prefix = cleanHost ? `[${tag} · ${cleanHost}]` : `[${tag}]`;
  const raw = (typeof label === 'string' && label.trim())
    ? label.trim()
    : String(prompt || '').replace(/\s+/g, ' ').trim();
  const base = raw ? raw.slice(0, 48) : '子任务';
  if (base.toLowerCase().startsWith(prefix.toLowerCase())) return base;
  if (!cleanHost && base.toLowerCase().startsWith(`[${tag.toLowerCase()}]`)) return base;
  return `${prefix} ${base}`;
}

/**
 * Suppress DSH's automatic `subagent-settled` / `subagent-report` wakeups on
 * the parent agent ONLY when the sender is a `[BTW]` child node.
 */
export function installParentBtwSettlementGuard({
  parentAgent,
  guardedParents,
  guardedParentRestorers,
  isBtwChild,
}) {
  if (!parentAgent || typeof parentAgent !== 'object') return;
  if (guardedParents.has(parentAgent)) return;

  const shouldSuppress = (input) => {
    const src = input?.source;
    if (!src || (src.kind !== 'subagent-settled' && src.kind !== 'subagent-report')) {
      return false;
    }
    const senderId = String(src.senderSessionId || '');
    return Boolean(senderId && isBtwChild(senderId));
  };

  const originals = {};
  for (const method of ['followup', 'steer', 'inject']) {
    if (typeof parentAgent[method] !== 'function') continue;
    const orig = parentAgent[method];
    originals[method] = orig;
    parentAgent[method] = function wrappedBtwGuard(input, ...rest) {
      if (shouldSuppress(input)) return;
      return orig.call(this, input, ...rest);
    };
  }

  const restore = () => {
    for (const [method, orig] of Object.entries(originals)) {
      try {
        if (parentAgent[method]?.name === 'wrappedBtwGuard') {
          parentAgent[method] = orig;
        }
      } catch {}
    }
  };
  guardedParents.set(parentAgent, restore);
  const parentId = String(parentAgent?.id || parentAgent?.session?.id || '');
  if (parentId) {
    guardedParentRestorers.set(parentId, restore);
  }
}

export async function readChildSessionTurns({ childId, agents, sessionPersistence, activations }) {
  const cid = String(childId || '');
  if (!cid) return { turns: [], header: null, running: false };

  const liveAgent = agents?.get?.(cid);
  if (liveAgent) {
    const turns = extractSessionTurns(liveAgent);
    const running = liveAgent.status === 'running' || Boolean(liveAgent.running);
    return { turns, header: liveAgent.session?.header || null, running };
  }

  if (sessionPersistence) {
    try {
      if (typeof sessionPersistence.open === 'function') {
        const handle = await sessionPersistence.open(cid, 'read');
        try {
          const readRes = typeof handle?.read === 'function' ? await handle.read() : null;
          if (readRes || handle?.header) {
            return {
              turns: extractSessionTurns(null, readRes?.events || []),
              header: handle?.header || null,
              running: false,
            };
          }
        } finally {
          if (typeof handle?.[Symbol.asyncDispose] === 'function') {
            await handle[Symbol.asyncDispose]();
          } else if (typeof handle?.close === 'function') {
            await handle.close();
          }
        }
      }
    } catch {}
  }

  const rec = activations.get(cid);
  return {
    turns: [],
    header: null,
    running: rec?.status === 'running',
  };
}
