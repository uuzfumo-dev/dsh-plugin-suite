/**
 * Maps DSH native permission presets + Plan Mode to external driver modes.
 *
 * DSH permission dropdown presets & sandbox modes:
 *   - Plan Mode active OR `read-only`      -> ACP `plan`
 *   - `workspace-write` (default)          -> ACP `accept-edits` (commands & out-of-workspace ops trigger native approval card)
 *   - `danger-full-access` / `auto`        -> ACP `auto`
 */

export function mapToAcpMode({ planActive = false, preset = null, sandbox = null, approval = null } = {}) {
  if (planActive === true) {
    return 'plan';
  }

  const normalizedPreset = typeof preset === 'string' ? preset.trim().toLowerCase() : '';
  const normalizedSandbox = typeof sandbox === 'string' ? sandbox.trim().toLowerCase() : '';

  if (normalizedPreset === 'read-only' || normalizedSandbox === 'read-only') {
    return 'plan';
  }

  if (isFullAccessPermission({ preset, sandbox }) && isAutoApprovePermission({ preset, sandbox, approval })) {
    return 'auto';
  }

  return 'accept-edits';
}

export function isFullAccessPermission({ planActive = false, preset = null, sandbox = null } = {}) {
  if (planActive === true) return false;
  const normalizedPreset = typeof preset === 'string' ? preset.trim().toLowerCase() : '';
  const normalizedSandbox = typeof sandbox === 'string' ? sandbox.trim().toLowerCase() : '';
  if (normalizedSandbox) return normalizedSandbox === 'danger-full-access';
  return normalizedPreset === 'auto' || normalizedPreset === 'danger-full-access';
}

export function isAutoApprovePermission({ planActive = false, preset = null, sandbox = null, approval = null } = {}) {
  if (planActive === true) return false;
  const normalizedApproval = typeof approval === 'string' ? approval.trim().toLowerCase() : '';
  if (normalizedApproval && normalizedApproval !== 'never') return false;
  return isFullAccessPermission({ planActive, preset, sandbox });
}

/**
 * Returns true when DSH explicitly disabled approval prompts (`approval: 'never'`)
 * without full-access sandbox privileges (e.g., delegated subagents in workspace-write
 * or read-only mode), meaning out-of-scope approval asks must fail closed immediately.
 */
export function isFailClosedNoPrompt({ planActive = false, preset = null, sandbox = null, approval = null } = {}) {
  const normalizedApproval = typeof approval === 'string' ? approval.trim().toLowerCase() : '';
  return normalizedApproval === 'never' && !isAutoApprovePermission({ planActive, preset, sandbox, approval });
}

/**
 * Codex app-server approval/sandbox policy mapping helper.
 * Keeps sandbox scope decoupled from approval policy so `workspace-write + never`
 * never silently escalates to `danger-full-access`.
 */
export function mapToCodexPolicy({ planActive = false, preset = null, sandbox = null, approval = null } = {}) {
  const normalizedPreset = typeof preset === 'string' ? preset.trim().toLowerCase() : '';
  const normalizedSandbox = typeof sandbox === 'string' ? sandbox.trim().toLowerCase() : '';
  const normalizedApproval = typeof approval === 'string' ? approval.trim().toLowerCase() : '';

  if (planActive === true || normalizedPreset === 'read-only' || normalizedSandbox === 'read-only') {
    return {
      sandbox: 'read-only',
      approvalPolicy: normalizedApproval === 'never' ? 'never' : 'on-request',
    };
  }
  if (isFullAccessPermission({ planActive, preset: normalizedPreset, sandbox: normalizedSandbox })) {
    const approvalPolicy =
      isAutoApprovePermission({ planActive, preset, sandbox, approval }) ? 'never' : 'on-request';
    return { sandbox: 'danger-full-access', approvalPolicy };
  }
  const isExplicitWorkspaceWrite =
    normalizedSandbox === 'workspace-write' || (!normalizedSandbox && normalizedPreset === 'workspace-write');
  return {
    sandbox: 'workspace-write',
    approvalPolicy: normalizedApproval === 'never' && isExplicitWorkspaceWrite ? 'never' : 'on-request',
  };
}

function readOptionalService(ctx, name) {
  if (!ctx) return undefined;
  if (typeof ctx.get === 'function') return ctx.get(name);
  return ctx[name];
}

/**
 * Safely read the live permission preset, sandbox/approval knobs, and plan mode
 * for a DSH Agent instance. Never fabricates `planActive: true` on lookup
 * errors — logs a warning and falls back safely to workspace-write + ask.
 */
export function readSessionPermissions(ctx, agent, logger = null) {
  const session = agent?.session;
  const log = logger || (typeof ctx?.logger === 'function' ? ctx.logger('dsh-agent-bridge') : null);
  let planActive = false;
  let planRead = false;
  let preset = null;
  let sandbox = null;
  let approval = null;
  let permError = false;

  if (!session) {
    return { planActive, preset, sandbox, approval };
  }

  // 1. Read Plan Mode (agent.ctx.planMode when isolated per preset, or host ctx.planMode)
  try {
    const planSvc = readOptionalService(agent?.ctx, 'planMode') || readOptionalService(ctx, 'planMode');
    if (planSvc) {
      if (typeof planSvc.selectedActive === 'function') {
        planRead = true;
        planActive = Boolean(planSvc.selectedActive(session));
      } else if (typeof planSvc.get === 'function') {
        const state = planSvc.get(agent);
        planRead = true;
        planActive = Boolean(state?.pending ?? state?.active);
      } else if (typeof planSvc.loggedActive === 'function') {
        planRead = true;
        planActive = Boolean(planSvc.loggedActive(session));
      }
    }
  } catch (err) {
    log?.warn?.(`[dsh-agent-bridge] failed to read planMode state: ${err?.message || err}`);
  }

  // 2. Read Permission Presets (ctx.permissionPresets — prefer live `permissionState()` so
  //    explicit session overrides like delegated `auto` subagents' `approval: 'never'` are preserved,
  //    then recover any missing knobs from public events, then `resolve(preset)`).
  let permSvc = null;
  try {
    permSvc = readOptionalService(agent?.ctx, 'permissionPresets') || readOptionalService(ctx, 'permissionPresets');
    if (permSvc) {
      if (typeof permSvc.current === 'function') {
        preset = permSvc.current(session) ?? null;
      }
      if (typeof permSvc.permissionState === 'function') {
        const st = permSvc.permissionState(session);
        if (st) {
          sandbox = st.sandbox ?? null;
          approval = st.approval ?? null;
          if (!preset && st.preset) preset = st.preset;
        }
      }
    }
  } catch (err) {
    log?.warn?.(`[dsh-agent-bridge] failed to read permissionPresets state: ${err?.message || err}`);
    permError = true;
  }

  // 3. Recover explicit session events when either knob or plan state is still unknown
  const needLoggedPermissions = sandbox === null || approval === null || preset === null;
  if (!planRead || needLoggedPermissions) {
    let events = [];
    try {
      events = typeof session.snapshotEvents === 'function'
        ? (session.snapshotEvents() || [])
        : (Array.isArray(session.log) ? session.log : []);
    } catch (err) {
      log?.warn?.(`[dsh-agent-bridge] failed to read session events: ${err?.message || err}`);
    }
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      if (!ev) continue;
      if (preset === null && ev.type === 'permission/preset' && ev.data?.preset) {
        preset = ev.data.preset;
      }
      if (sandbox === null && ev.type === 'sandbox/mode' && ev.data?.mode) {
        sandbox = ev.data.mode;
      }
      if (approval === null && ev.type === 'approval/policy' && ev.data?.policy) {
        approval = ev.data.policy;
      }
      if (!planRead && ev.type === 'plan/mode' && typeof ev.data?.active === 'boolean') {
        planActive = ev.data.active;
        planRead = true;
      }
    }
  }

  // 4. Fill any still-missing knob from `permissionPresets.resolve(preset)`
  if (permSvc && (!sandbox || !approval) && preset && preset !== 'custom' && typeof permSvc.resolve === 'function') {
    try {
      const spec = permSvc.resolve(preset);
      if (spec) {
        sandbox = sandbox ?? spec.sandbox ?? null;
        approval = approval ?? spec.approval ?? null;
      }
    } catch (resolveErr) {
      log?.warn?.(`[dsh-agent-bridge] permissionPresets.resolve(${preset}) failed: ${resolveErr?.message || resolveErr}`);
      permError = true;
    }
  }

  if (permError && !sandbox && !approval) {
    if (preset === 'read-only') {
      return { planActive, preset, sandbox: 'read-only', approval: 'ask' };
    }
    return { planActive, preset: null, sandbox: 'workspace-write', approval: 'ask' };
  }

  return { planActive, preset, sandbox, approval };
}

export function resolveAcpModeForAgent(ctx, agent) {
  const state = readSessionPermissions(ctx, agent);
  return {
    ...state,
    mode: mapToAcpMode(state),
  };
}
