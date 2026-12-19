'use strict';

const React = require('react');
const jsx = require('react/jsx-runtime');
const { useState, useEffect, useCallback, useMemo, useRef } = React;
const { Button, Tag } = require('@deepseek-ai/dsh-client-ui-primitives');
const { apiCall, copyToClipboard } = require('./api.cjs');
const { t, useBridgeI18n, localizedError, translateMessage } = require('./i18n.cjs');

const SUBAGENT_CHAT_KIND = 'subagentchat';
const SUBAGENT_CHAT_PREFIX = 'dsh-resource://subagentchat/session/';

function buildSubagentChatAddress(parentSessionId, childSessionId, mode = 'continuable') {
  const query = new URLSearchParams({
    parent: String(parentSessionId || ''),
    mode: String(mode || 'continuable'),
  });
  return SUBAGENT_CHAT_PREFIX + encodeURIComponent(String(childSessionId || '')) + '?' + query.toString();
}

function insertTextIntoSessionDraft(ctx, sessions, targetSessionId, text) {
  if (!targetSessionId || !text) return false;
  try {
    const actx = sessions?.scope?.(targetSessionId);
    const conversation = ctx?.get?.('conversation');
    if (!actx || !conversation?.input?.for) return false;
    const input = conversation.input.for(actx);
    if (!input || typeof input.setDraft !== 'function') return false;
    const snap = input.state?.getSnapshot?.() || {};
    if (snap.phase === 'adjudicating' || snap.phase === 'submitting') return false;
    const curDraft = typeof snap.draft === 'string' ? snap.draft : '';
    const sep = curDraft.trim() ? '\n\n' : '';
    const payload = curDraft ? (curDraft + sep + text) : text;
    input.setDraft(payload);
    return true;
  } catch {
    return false;
  }
}

function stripBtwPrefixTitle(rawTitle) {
  const clean = String(rawTitle || '').replace(/^\[BTW[^\]]*\]\s*/i, '').trim();
  return clean || t('btw.promotedTitle');
}

/**
 * Lightweight client for v1.3+ native DSH `[BTW]` subagent nodes:
 * - Listens to `/api/agent-bridge/events` SSE for `open_subagent` notifications
 *   so `/btw` automatically focuses the native `subagentchat` tab in the right sidebar;
 * - Exposes `btw-node/*` helper actions for `BtwNodeActionDock`.
 */
function createBtwNodeClient({ onOpenSubagentRequest } = {}) {
  const listeners = new Set();
  const knownBtwNodeIds = new Set();
  let eventSource = null;
  let reconnectTimer = null;
  let disposed = false;

  const notify = () => {
    for (const fn of listeners) {
      try { fn(); } catch {}
    }
  };

  const connectEvents = () => {
    if (disposed || typeof EventSource === 'undefined') return;
    if (eventSource) return;
    try {
      const es = new EventSource('api/agent-bridge/events');
      eventSource = es;
      es.onmessage = (ev) => {
        if (!ev?.data) return;
        let payload;
        try {
          payload = JSON.parse(ev.data);
        } catch {
          return;
        }
        if ((payload?.type === 'open-subagent' || payload?.type === 'open_subagent') && payload.childId) {
          knownBtwNodeIds.add(String(payload.childId));
          notify();
          try {
            onOpenSubagentRequest?.({
              parentSessionId: String(payload.parentSessionId || payload.sessionId || ''),
              childId: String(payload.childId),
              label: String(payload.label || ''),
              target: String(payload.target || ''),
              mode: String(payload.mode || 'continuable'),
            });
          } catch {}
        }
      };
      es.onerror = () => {
        try { es.close(); } catch {}
        if (eventSource === es) eventSource = null;
        if (!disposed && !reconnectTimer) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connectEvents();
          }, 3000);
        }
      };
    } catch {}
  };

  connectEvents();

  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    isKnownBtwNode(childId) {
      return Boolean(childId && knownBtwNodeIds.has(String(childId)));
    },
    markKnownBtwNode(childId) {
      if (!childId) return;
      const cid = String(childId);
      if (!knownBtwNodeIds.has(cid)) {
        knownBtwNodeIds.add(cid);
        notify();
      }
    },
    async getBtwNodeInfo(childId) {
      if (!childId) return { ok: true, isBtw: false };
      return apiCall('btw-node/info?childId=' + encodeURIComponent(String(childId)));
    },
    async extractBtwNode(childId, { mode = 'latest', note = '' } = {}) {
      return apiCall('btw-node/extract', { childId, mode, note });
    },
    async sendBackBtwNode(childId, { parentSessionId = '', mode = 'latest', note = '' } = {}) {
      return apiCall('btw-node/send-back', { childId, parentSessionId, mode, note });
    },
    dispose() {
      disposed = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (eventSource) {
        try { eventSource.close(); } catch {}
        eventSource = null;
      }
      listeners.clear();
    },
  };
}

/**
 * Lightweight native dock rendered right above the composer ONLY inside `[BTW]`
 * native DSH child conversations (`subagentchat` tabs or focused BTW subagents).
 */
function BtwNodeActionDock({ sessionId, ctx, sessions, btwClient }) {
  const { t } = useBridgeI18n();
  const [listSnap, setListSnap] = useState(() => sessions?.list?.getSnapshot?.() || { byId: {} });
  const [remoteInfo, setRemoteInfo] = useState(null);
  const [busyAction, setBusyAction] = useState('');
  const [feedback, setFeedback] = useState(null);
  const toastTimer = useRef(null);
  const toastMounted = useRef(false);
  useEffect(() => {
    toastMounted.current = true;
    return () => {
      toastMounted.current = false;
      clearTimeout(toastTimer.current);
    };
  }, []);
  const checkedRef = useRef('');

  useEffect(() => {
    if (!sessions?.list?.subscribe) return;
    const sync = () => {
      try {
        setListSnap(sessions.list.getSnapshot() || { byId: {} });
      } catch {}
    };
    sync();
    return sessions.list.subscribe(sync);
  }, [sessions]);

  useEffect(() => {
    if (!btwClient?.subscribe) return;
    return btwClient.subscribe(() => {
      setRemoteInfo((prev) => (prev ? { ...prev } : prev));
    });
  }, [btwClient]);

  const summary = sessionId ? listSnap?.byId?.[sessionId] : null;
  const subagentAddr = useMemo(() => {
    if (!sessionId || !sessions?.subagentAddress) return undefined;
    try {
      return sessions.subagentAddress(sessionId);
    } catch {
      return undefined;
    }
  }, [sessions, sessionId, listSnap]);

  const isSubagentSession = Boolean(subagentAddr || summary?.origin === 'subagent');
  const titleLooksBtw = /^\[BTW\b/i.test(String(summary?.displayTitle || ''));
  const knownLocalBtw = Boolean(sessionId && btwClient?.isKnownBtwNode?.(sessionId));

  useEffect(() => {
    if (!sessionId || !isSubagentSession) {
      setRemoteInfo(null);
      return;
    }
    if (checkedRef.current === sessionId) return;
    checkedRef.current = sessionId;
    let cancelled = false;
    btwClient?.getBtwNodeInfo?.(sessionId)
      .then((info) => {
        if (cancelled) return;
        setRemoteInfo(info || null);
        if (info?.isBtw) btwClient?.markKnownBtwNode?.(sessionId);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [sessionId, isSubagentSession, btwClient]);

  const isBtwNode = Boolean(
    isSubagentSession && (knownLocalBtw || titleLooksBtw || remoteInfo?.isBtw)
  );

  const showToast = useCallback((kind, message) => {
    if (!toastMounted.current) return;
    clearTimeout(toastTimer.current);
    setFeedback({ kind, message });
    toastTimer.current = setTimeout(() => setFeedback(null), 3200);
  }, []);
  const feedbackText = feedback ? translateMessage(feedback.message) : '';

  const parentSessionId = String(
    subagentAddr?.parentSessionId || summary?.parentId || remoteInfo?.parentSessionId || ''
  );
  const isRunning = Boolean(summary?.running);

  const handleFillParent = useCallback(async () => {
    if (!sessionId || busyAction) return;
    setBusyAction('fill');
    setFeedback(null);
    try {
      const res = await btwClient.extractBtwNode(sessionId, { mode: 'latest' });
      const targetParent = parentSessionId || res?.parentSessionId || '';
      const text = String(res?.text || '').trim();
      if (!text) throw localizedError('btw.emptyAnswer');
      const inserted = targetParent ? insertTextIntoSessionDraft(ctx, sessions, targetParent, text) : false;
      if (inserted) {
        showToast('ok', { key: 'btw.inserted' });
      } else {
        await copyToClipboard(text);
        showToast('ok', { key: 'btw.copiedAnswer' });
      }
    } catch (err) {
      showToast('err', err);
    } finally {
      setBusyAction('');
    }
  }, [sessionId, busyAction, btwClient, parentSessionId, ctx, sessions, showToast]);

  const handleSendBack = useCallback(async () => {
    if (!sessionId || busyAction) return;
    setBusyAction('send');
    setFeedback(null);
    try {
      await btwClient.sendBackBtwNode(sessionId, {
        parentSessionId,
        mode: 'latest',
      });
      showToast('ok', { key: 'btw.sentBack' });
    } catch (err) {
      showToast('err', err);
    } finally {
      setBusyAction('');
    }
  }, [sessionId, busyAction, btwClient, parentSessionId, showToast]);

  const handlePromote = useCallback(async () => {
    if (!sessionId || busyAction || isRunning) return;
    if (typeof sessions?.fork !== 'function') {
      showToast('err', { key: 'btw.forkUnavailable' });
      return;
    }
    setBusyAction('promote');
    setFeedback(null);
    try {
      const newId = await sessions.fork({ sessionId, increaseTitle: true });
      const cleanTitle = stripBtwPrefixTitle(summary?.displayTitle || remoteInfo?.label);
      try {
        await apiCall('btw-node/promote-link', {
          newSessionId: newId,
          sourceSessionId: sessionId,
          title: cleanTitle,
        });
      } catch {}
      try {
        const binding = sessions.binding?.(newId);
        if (binding?.session?.rename && cleanTitle) {
          await binding.session.rename(cleanTitle);
        }
      } catch {}
      const wsNav = ctx?.get?.('uiWorkspace');
      if (typeof wsNav?.openSession === 'function') {
        wsNav.openSession(newId);
      }
      showToast('ok', { key: 'btw.promoted' });
    } catch (err) {
      showToast('err', err);
    } finally {
      setBusyAction('');
    }
  }, [sessionId, busyAction, isRunning, sessions, summary, remoteInfo, ctx, showToast]);

  if (!isBtwNode) return null;

  return jsx.jsx('div', {
    className: 'dab-btw-dock',
    'data-dab-btw-dock': '1',
    'data-btw-child-id': sessionId,
    children: jsx.jsxs('div', {
      className: 'dab-btw-dock-panel',
      children: [
        jsx.jsxs('div', {
          className: 'dab-btw-dock-left',
          children: [
            jsx.jsx(Tag, { tone: 'neutral', children: t('btw.branchBadge') }),
            feedback && jsx.jsx('span', {
              role: feedback.kind === 'err' ? 'alert' : 'status',
              'aria-live': 'polite',
              className: 'dab-btw-dock-msg ' + (feedback.kind === 'ok' ? 'dab-btw-dock-msg-ok' : 'dab-btw-dock-msg-err'),
              title: feedbackText,
              children: feedbackText,
            }),
          ],
        }),
        jsx.jsxs('div', {
          className: 'dab-btw-dock-actions',
          children: [
            jsx.jsx(Button, {
              size: 'sm',
              variant: 'primary',
              'data-dab-btw-fill': '1',
              disabled: Boolean(busyAction) || isRunning,
              title: t('btw.insertToMainTitle'),
              onClick: () => void handleFillParent(),
              children: busyAction === 'fill' ? t('btw.working') : t('btw.insertToMain'),
            }),
            jsx.jsx(Button, {
              size: 'sm',
              variant: 'outline',
              'data-dab-btw-sendback': '1',
              disabled: Boolean(busyAction) || isRunning,
              title: t('btw.sendToMainTitle'),
              onClick: () => void handleSendBack(),
              children: busyAction === 'send' ? t('btw.working') : t('btw.sendToMain'),
            }),
            jsx.jsx(Button, {
              size: 'sm',
              variant: 'outline',
              'data-dab-btw-promote': '1',
              disabled: Boolean(busyAction) || isRunning,
              title: t('btw.promoteTitle'),
              onClick: () => void handlePromote(),
              children: busyAction === 'promote' ? t('btw.working') : t('btw.promote'),
            }),
          ],
        }),
      ],
    }),
  });
}

module.exports = {
  SUBAGENT_CHAT_KIND,
  SUBAGENT_CHAT_PREFIX,
  buildSubagentChatAddress,
  insertTextIntoSessionDraft,
  stripBtwPrefixTitle,
  createBtwNodeClient,
  BtwNodeActionDock,
};
