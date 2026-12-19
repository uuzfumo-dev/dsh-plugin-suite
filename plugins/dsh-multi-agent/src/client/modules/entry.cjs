'use strict';

const jsx = require('react/jsx-runtime');
const { acquireStyle } = require('./styles.cjs');
const { apiCall } = require('./api.cjs');
const { attachLocaleService, t } = require('./i18n.cjs');
const { ExternalAgentIcon } = require('./icons.cjs');
const { ExternalAgentsSection } = require('./settings-section.cjs');
const { UnifiedDirectoryFlow } = require('./directory-modal.cjs');
const {
  REMOTE_FILE_TAB_ID,
  remoteFileAddress,
  remoteFileTabDefinition,
  RemoteFileTabTitle,
  RemoteFileTab,
  createFileLinkInterceptor,
} = require('./file-preview.cjs');
const {
  SUBAGENT_CHAT_KIND,
  buildSubagentChatAddress,
  createBtwNodeClient,
  BtwNodeActionDock,
} = require('./btw-dock.cjs');
const {
  EXT_TOOL_EVENT_TYPE,
  EXT_TOOL_NODE_KIND,
  CHANGES_REVIEW_TAB_ID,
  changesReviewAddress,
  changesReviewTabDefinition,
  createReviewStore,
  createTurnChangesRegistry,
  mergeExternalToolState,
  ExternalToolNodeView,
  ExternalTurnTailView,
  ExternalChangesReviewTab,
  ExternalChangesReviewTabTitle,
} = require('./tool-rows.cjs');

const PANEL_ID = 'external-agents';

const BRIDGE_APPROVAL_IDS = new Set([
  'acp-permission',
  'codex-cmd-approval',
  'codex-file-approval',
  'bridge-automation-permission',
]);

function selectBridgeApproval(pending) {
  if (pending?.kind !== 'question' || !Array.isArray(pending.questions) || pending.questions.length !== 1) {
    return null;
  }
  const item = pending.questions[0];
  if (!item || !BRIDGE_APPROVAL_IDS.has(item.id) || item.intent?.kind !== 'approval') {
    return null;
  }
  return { pending, item, intent: item.intent };
}

function BridgeApprovalCard({ matched, resolveText, renderFactorySlot }) {
  const { pending, item, intent } = matched;
  const remember = intent.remember && typeof intent.remember === 'object' && intent.remember.approve && intent.remember.reject
    ? intent.remember
    : null;
  const answer = (label) => pending.answer({ answers: [{ id: item.id, selected: [label] }] });
  const title = intent.display?.question
    ? resolveText(intent.display.question)
    : item.question;
  const description = item.detail !== undefined
    ? (intent.display?.detail ? resolveText(intent.display.detail) : item.detail)
    : undefined;
  // When `remember` is shown, let DSH 0.3 ApprovalCard render its native localized Allow label
  // instead of overriding with Allow-once while the Remember checkbox grants Always.
  const allowLabel = !remember && intent.display?.approve
    ? resolveText(intent.display.approve)
    : undefined;

  return renderFactorySlot('conversation.approval.card', {
    requestKey: pending.key,
    title,
    ...(description !== undefined ? { description } : {}),
    ...(intent.subject !== undefined ? { subject: intent.subject } : {}),
    ...(allowLabel !== undefined ? { allowLabel } : {}),
    canAnswer: () => {
      try {
        const snap = pending.snapshot?.();
        if (!snap) return true;
        return snap.channel !== 'none' && !snap.closed;
      } catch {
        return true;
      }
    },
    onAllow: () => answer(intent.approve),
    onReject: () => answer(intent.reject),
    ...(remember
      ? {
          remember: {
            onAllow: () => answer(remember.approve),
            onReject: () => answer(remember.reject),
          },
        }
      : {}),
  });
}

function ExternalAgentsMainView({ onSidebarPreference }) {
  return jsx.jsx('div', {
    className: 'dab-main-view',
    'data-main-view': PANEL_ID,
    children: jsx.jsx('div', {
      className: 'dab-main-view-inner',
      children: jsx.jsx(ExternalAgentsSection, { variant: 'page', onSidebarPreference }),
    }),
  });
}

const inject = ['slots'];

function apply(ctx) {
  ctx.effect(() => acquireStyle(), 'dsh-agent-bridge: styles');
  let officialSidebarCtrl = null;
  const turnChanges = createTurnChangesRegistry();
  ctx.effect(() => () => turnChanges.reset(), 'dsh-agent-bridge: turn changes');
  if (typeof ctx.on === 'function') {
    ctx.on('connection/reset', () => turnChanges.reset());
  }

  const openRemoteFile = (file) => {
    if (!file?.sessionId || !file?.path || typeof officialSidebarCtrl?.openResource !== 'function') return;
    officialSidebarCtrl.openResource(
      remoteFileAddress(file.sessionId, file.path),
      file.lineStart ? { params: { line: file.lineStart } } : undefined
    );
  };
  const openChangesReview = (coordinates, index = 0) => {
    if (!coordinates?.sessionId || !coordinates?.turn || typeof officialSidebarCtrl?.openResource !== 'function') return;
    officialSidebarCtrl.openResource(changesReviewAddress(coordinates), { params: { index } });
  };

  const fileLinks = createFileLinkInterceptor({ onOpenRemoteFile: openRemoteFile });
  ctx.effect(() => {
    if (typeof document === 'undefined') return;
    document.addEventListener?.('click', fileLinks.onClick, true);
    return () => document.removeEventListener?.('click', fileLinks.onClick, true);
  }, 'dsh-agent-bridge: chat file links');

  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
    {
      name: 'conversation.chat.turnTail',
      id: 'dsh-multi-agent-turn-tail',
      order: 20,
      inject: () => ({ fileLinks, turnChanges, openChangesReview }),
    },
    ExternalTurnTailView
  ));

  // Bind to DSH native `ctx.locale` when mounted so language toggles in
  // General Settings immediately switch our plugin's UI between zh & en.
  ctx.inject(['locale'], (locCtx) => {
    locCtx.effect(
      () => attachLocaleService(locCtx.locale),
      'dsh-agent-bridge: native locale dictionaries'
    );
  });

  let sidebarDisposers = [];
  let disposed = false;
  let preferenceUpdated = false;
  const disposeSlot = (registration) => {
    try {
      if (typeof registration === 'function') registration();
      else registration?.dispose?.();
    } catch {}
  };
  const registerDynamicSlot = (slotName, meta, component) => {
    let active = true;
    let unregister = null;
    const scope = ctx.slots.inject(slotName, (slotCtx) => {
      if (!active) return;
      unregister = (slotCtx?.slots || ctx.slots).register(meta, component);
    });
    return () => {
      if (!active) return;
      active = false;
      disposeSlot(unregister);
      if (scope !== unregister) disposeSlot(scope);
    };
  };
  const removeSidebar = () => {
    for (const dispose of sidebarDisposers.splice(0).reverse()) dispose();
  };
  const applySidebar = (enabled) => {
    if (disposed || enabled === (sidebarDisposers.length > 0)) return;
    if (!enabled) {
      removeSidebar();
      return;
    }
    sidebarDisposers = [
      registerDynamicSlot('main',
        { name: 'main', key: PANEL_ID },
        () => jsx.jsx(ExternalAgentsMainView, { onSidebarPreference }),
      ),
      registerDynamicSlot('sidebar.panellist',
        { name: 'sidebar.panellist', id: PANEL_ID, order: 35, label: () => t('nav.title') },
        ExternalAgentIcon,
      ),
    ];
  };
  const onSidebarPreference = (enabled) => {
    preferenceUpdated = true;
    applySidebar(enabled);
  };

  ctx.effect(() => {
    const controller = new AbortController();
    void apiCall('state', undefined, { signal: controller.signal }).then(({ state }) => {
      if (!preferenceUpdated) applySidebar(state?.ui?.showSidebarEntry === true);
    }).catch(() => {});
    return () => {
      disposed = true;
      controller.abort();
      removeSidebar();
    };
  }, 'dsh-agent-bridge: sidebar preference');

  ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      {
        name: 'settings.section',
        id: PANEL_ID,
        order: 35,
        label: () => t('nav.title'),
      },
      () => jsx.jsx(ExternalAgentsSection, { variant: 'modal', onSidebarPreference })
    )
  );

  ctx.slots.inject('settings.section.icon', () =>
    ctx.slots.register(
      {
        name: 'settings.section.icon',
        id: PANEL_ID,
      },
      ExternalAgentIcon
    )
  );

  // Register native monochrome chat rows for external Agent tool calls.
  ctx.inject(['uiConversation'], (convCtx) => {
    const matchExtTool = (event) => {
      const cid = event?.data?.callId;
      if (!cid) return null;
      return {
        id: String(cid),
        role: event?.data?.phase === 'start' ? 'start' : 'update',
      };
    };
    convCtx.effect(
      () =>
        convCtx.uiConversation.events.register({
          kind: EXT_TOOL_NODE_KIND,
          target: 'chat',
          match: {
            [EXT_TOOL_EVENT_TYPE]: matchExtTool,
          },
          start: (_context, match) => mergeExternalToolState(null, match.event),
          update: (context, match) => mergeExternalToolState(context.state, match.event),
          publication: () => 'immediate',
          buildViewNode: (context) => {
            const current = context.current?.get?.('chat');
            let state = context.state;
            if (!state && Array.isArray(context.matches) && context.matches.length > 0) {
              for (const m of context.matches) {
                state = mergeExternalToolState(state, m.event);
              }
            }
            if (!state || !state.callId) return current ?? null;
            const anchorSeq = context.start?.event?.seq ?? state.seq ?? context.matches?.[0]?.event?.seq ?? 0;
            const location = context.start?.location ?? context.matches?.[0]?.location ?? { kind: 'unresolved' };
            if (
              current &&
              current.data === state &&
              current.anchorSeq === anchorSeq &&
              current.location === location
            ) {
              return current;
            }
            const viewNode = {
              key: context.key,
              kind: EXT_TOOL_NODE_KIND,
              id: context.id,
              target: 'chat',
              anchorSeq,
              location,
              visibility: 'visible',
              data: state,
            };
            queueMicrotask(() => turnChanges.recordNode(viewNode));
            return viewNode;
          },
        }),
      'dsh-agent-bridge: ext-tool conversation node'
    );
  });

  // Render external agent permission approvals via DSH's native `conversation.approval.card`
  // (same official pattern used by `@deepseek-ai/dsh-cua`) instead of generic `QuestionFlow`.
  ctx.slots.inject('conversation.composer', () =>
    ctx.slots.register(
      {
        name: 'conversation.composer',
        priority: -1,
        select: ({ pendingInteraction }) => selectBridgeApproval(pendingInteraction),
        inject: () => ({
          resolveText: (text) => {
            if (!text) return '';
            if (typeof text === 'string') return text;
            try {
              const locSvc = typeof ctx.get === 'function' ? ctx.get('locale') : ctx.locale;
              if (typeof locSvc?.resolveText === 'function') {
                return locSvc.resolveText(text);
              }
            } catch {}
            return text.en || text.zh || Object.values(text)[0] || '';
          },
        }),
      },
      BridgeApprovalCard
    )
  );

  // Enhance native workspace "+" directory picker with unified Local + Remote SSH tabs
  ctx.inject(['uiWorkspace'], (wsCtx) => {
    const injected = () => {
      const desktopPicker = typeof globalThis !== 'undefined' ? globalThis.__DSH_DIRECTORY_PICKER__ : undefined;
      const hasNativeDesktopPicker = Boolean(desktopPicker && typeof desktopPicker.pick === 'function');
      return {
        listDirectory: (p, signal) => wsCtx.uiWorkspace.listDirectory(p, signal),
        createDirectory: (p, name) => wsCtx.uiWorkspace.createDirectory(p, name),
        hasNativeDesktopPicker,
        pickNativeDirectory: hasNativeDesktopPicker ? () => desktopPicker.pick() : null,
      };
    };
    const registerFlow = (slotName) =>
      wsCtx.slots.inject(slotName, () =>
        wsCtx.slots.register(
          { name: slotName, priority: -10, inject: injected },
          UnifiedDirectoryFlow
        )
      );
    registerFlow('sidebar.workspaces.directoryFlow');
    registerFlow('conversation.hero.workspace.directoryFlow');
    registerFlow('workspace.picker.directoryFlow');
  });

  // Native `[BTW]` subagent tab auto-opener
  let sessionsSvc = null;

  const pendingSidebarOpens = new Set();
  let sidebarOpenerDisposed = false;
  ctx.effect(() => () => {
    sidebarOpenerDisposed = true;
    for (const cancel of pendingSidebarOpens) cancel();
  }, 'dsh-agent-bridge: cancel pending subagent opens');

  const openSubagentInRightSidebar = ({ parentSessionId, childId, mode = 'continuable' } = {}) => {
    if (sidebarOpenerDisposed || !parentSessionId || !childId) return;
    const addr = buildSubagentChatAddress(parentSessionId, childId, mode);
    const open = () => {
      if (sidebarOpenerDisposed) return;
      if (typeof officialSidebarCtrl?.openResource === 'function') {
        try {
          officialSidebarCtrl.openResource(addr, { kind: SUBAGENT_CHAT_KIND });
          if (officialSidebarCtrl.isExpanded?.() === false) officialSidebarCtrl.toggleExpanded?.();
          return;
        } catch {}
      }
      try {
        const target = { parentSessionId, childSessionId: childId, mode };
        const workspace = ctx.get?.('uiWorkspace');
        if (typeof workspace?.openSession === 'function') workspace.openSession(target);
      } catch {}
    };
    const isReady = () => {
      try {
        const row = sessionsSvc?.list?.getSnapshot?.()?.byId?.[childId];
        if (!row) return false;
        const subLabel = row.projectionValues !== undefined
          ? row.projectionValues?.subagent?.label?.trim?.()
          : row.displayTitle?.trim?.();
        return Boolean(subLabel && subLabel !== childId);
      } catch {
        return false;
      }
    };
    const refresh = () => {
      try { sessionsSvc?.refresh?.()?.catch?.(() => {}); } catch {}
      try { sessionsSvc?.refreshProjections?.(childId)?.catch?.(() => {}); } catch {}
      try { sessionsSvc?.refreshProjections?.(parentSessionId)?.catch?.(() => {}); } catch {}
    };

    refresh();
    if (!sessionsSvc || isReady()) {
      open();
      return;
    }
    let unsubscribe;
    let pollTimer;
    let timeout;
    const cancel = () => {
      if (!pendingSidebarOpens.delete(cancel)) return false;
      clearTimeout(timeout);
      clearInterval(pollTimer);
      try { unsubscribe?.(); } catch {}
      return true;
    };
    const finish = () => {
      if (cancel()) open();
    };
    const check = () => {
      if (isReady()) finish();
    };
    pendingSidebarOpens.add(cancel);
    pollTimer = setInterval(() => {
      refresh();
      check();
    }, 180);
    timeout = setTimeout(finish, 2500);
    try {
      unsubscribe = sessionsSvc.list?.subscribe?.(check);
      if (!pendingSidebarOpens.has(cancel)) unsubscribe?.();
    } catch {}
  };

  ctx.slots.inject('conversation.chat.node', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.node',
        key: EXT_TOOL_NODE_KIND,
        inject: () => ({ fileLinks, openSubagent: openSubagentInRightSidebar }),
      },
      ExternalToolNodeView
    )
  );

  const btwClient = createBtwNodeClient({
    onOpenSubagentRequest: (info) => openSubagentInRightSidebar(info),
  });
  ctx.effect(() => () => btwClient.dispose(), 'dsh-agent-bridge: btw node event stream');

  ctx.inject(['sessions'], (sessCtx) => {
    sessionsSvc = sessCtx.sessions;
    sessCtx.slots.inject('conversation.input.dock', () =>
      sessCtx.slots.register(
        {
          name: 'conversation.input.dock',
          id: 'dsh-agent-bridge-btw-actions',
          order: 5,
          inject: (sessionId) => ({
            sessionId,
            ctx: sessCtx,
            sessions: sessCtx.sessions,
            btwClient,
          }),
        },
        BtwNodeActionDock
      )
    );
    sessCtx.effect(() => () => {
      if (sessionsSvc === sessCtx.sessions) sessionsSvc = null;
    }, 'dsh-agent-bridge: sessions binding');
  });

  // Observe right sidebar controller to open subagent, changes-review, and remote-file tabs
  ctx.inject(['sidebarRight'], (srCtx) => {
    officialSidebarCtrl = srCtx.sidebarRight;
    srCtx.effect(() => () => {
      if (officialSidebarCtrl === srCtx.sidebarRight) officialSidebarCtrl = null;
    }, 'dsh-agent-bridge: sidebarRight controller');
  });

  // Register native right-sidebar tab types (changes review + SSH remote file preview)
  ctx.inject(['sidebarRightTabs'], (tabsCtx) => {
    tabsCtx.effect(
      () => tabsCtx.sidebarRightTabs.register(changesReviewTabDefinition(t)),
      'dsh-agent-bridge: changes-review tab type'
    );
    tabsCtx.effect(
      () => tabsCtx.slots.inject('sidebar.right.pane.tab', () => tabsCtx.slots.register(
        {
          name: 'sidebar.right.pane.tab',
          key: CHANGES_REVIEW_TAB_ID,
          store: createReviewStore(),
          inject: () => ({ hooks: { turnChanges: turnChanges.state } }),
        },
        ExternalChangesReviewTab
      )),
      'dsh-agent-bridge: changes-review tab body'
    );
    tabsCtx.effect(
      () => tabsCtx.slots.inject('sidebar.right.pane.tab.title', () => tabsCtx.slots.register(
        {
          name: 'sidebar.right.pane.tab.title',
          key: CHANGES_REVIEW_TAB_ID,
        },
        ExternalChangesReviewTabTitle
      )),
      'dsh-agent-bridge: changes-review tab title'
    );
    tabsCtx.effect(
      () => tabsCtx.sidebarRightTabs.register(remoteFileTabDefinition()),
      'dsh-agent-bridge: remote-file tab type'
    );
    tabsCtx.effect(
      () => tabsCtx.slots.inject('sidebar.right.pane.tab', () => tabsCtx.slots.register(
        {
          name: 'sidebar.right.pane.tab',
          key: REMOTE_FILE_TAB_ID,
        },
        RemoteFileTab
      )),
      'dsh-agent-bridge: remote-file tab body'
    );
    tabsCtx.effect(
      () => tabsCtx.slots.inject('sidebar.right.pane.tab.title', () => tabsCtx.slots.register(
        {
          name: 'sidebar.right.pane.tab.title',
          key: REMOTE_FILE_TAB_ID,
        },
        RemoteFileTabTitle
      )),
      'dsh-agent-bridge: remote-file tab title'
    );
  });
}

module.exports = { inject, apply };
