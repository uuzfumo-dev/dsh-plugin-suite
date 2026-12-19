/**
 * Explicit capability declarations for external agent engines (TASK-21.3 §2).
 *
 * Orchestration and UI code should inspect these capability flags instead of
 * hardcoding engine names or faking unsupported host/protocol features.
 */
export const ENGINE_CAPABILITIES = Object.freeze({
  antigravity: Object.freeze({
    processModel: 'shared-per-host',      // 'shared-per-host' | 'one-per-session'
    localSupported: true,
    remoteSupported: true,
    streamingGranularity: 'chunk',        // 'token' | 'chunk' | 'step'
    cancelMode: 'rpc',                    // 'rpc' | 'kill-and-resume'
    steer: false,                         // constrained by DSH LlmAdapter seam
    hotSwitchModel: true,
    nativeCompact: false,                 // falls back to ACP /compact prompt
    nativePlanMode: true,
    nativeFork: false,                    // /btw falls back to structured snapshot handoff
    nativeRollback: false,                // rewind recreates session + seeds transcript
    mcpInjection: 'per-session',          // 'per-session' | 'thread-config' | 'patch-file'
    modelDiscovery: 'native',             // 'native' | 'acp-probe'
    liveQuota: true,
    userQuestions: 'tool-mapped',         // 'native' | 'tool-mapped' | 'none'
    approvalGranularity: 'standard',      // 'standard' | 'once-only'
  }),
  codex: Object.freeze({
    processModel: 'shared-per-host',
    localSupported: true,
    remoteSupported: true,
    streamingGranularity: 'token',
    cancelMode: 'rpc',
    steer: false,                         // protocol has turn/steer, but DSH LlmAdapter has no seam
    hotSwitchModel: true,
    nativeCompact: true,                  // thread/compact
    nativePlanMode: true,
    nativeFork: true,                     // thread/fork (same engine)
    nativeRollback: false,
    mcpInjection: 'thread-config',
    modelDiscovery: 'native',
    liveQuota: true,
    userQuestions: 'native',
    approvalGranularity: 'standard',
  }),
  // Reserved for Step 3 (TASK-21.4); driver is not implemented in Step 2:
  'dsh-remote': Object.freeze({
    processModel: 'one-per-session',
    localSupported: false,                // fail-closed when selected in a local workspace
    remoteSupported: true,
    streamingGranularity: 'step',         // session.event commits per step, not token deltas
    cancelMode: 'kill-and-resume',
    steer: false,
    hotSwitchModel: false,                // restart session process + session/resume on switch
    nativeCompact: true,
    nativePlanMode: true,
    nativeFork: false,
    nativeRollback: false,
    mcpInjection: 'patch-file',
    modelDiscovery: 'acp-probe',
    liveQuota: false,
    userQuestions: 'native',
    approvalGranularity: 'once-only',     // allowed-once / rejected / cancelled
  }),
});

export function getEngineCapabilities(engineId) {
  const key = String(engineId || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(ENGINE_CAPABILITIES, key)
    ? ENGINE_CAPABILITIES[key]
    : null;
}
