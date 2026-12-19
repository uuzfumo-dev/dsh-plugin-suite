/**
 * Session-aware permission guard for Gmail Agent tools.
 *
 * Matrix:
 * - danger-full-access: allow read / write / destructive directly
 * - auto: allow read directly; route write / destructive through ctx.approval.request
 * - workspace-write / read-only: allow read directly; hard-deny write / destructive
 * - custom / fallback: if sandbox === 'danger-full-access', honor approvalPolicy ('never' => allow, 'ask' => ask);
 *   otherwise hard-deny write / destructive
 * - missing session: fail-closed (allow read, hard-deny write / destructive)
 */
import type { GmailAccessLevel, GmailPermissionStatus } from '../shared/types.ts'

export interface DshSessionLike {
  readonly id?: string
}

export interface DshAgentLike {
  readonly id?: string
  readonly session?: DshSessionLike
}

export interface DshToolExecution {
  readonly agent?: DshAgentLike
  readonly callId?: string
  readonly signal?: AbortSignal
}

export interface DshPermissionContextLike {
  get(name: 'permissionPresets'): { current(session: DshSessionLike): string } | undefined
  get(name: 'sandboxPolicy'): { resolve(req?: { session?: DshSessionLike }): { mode?: string } | undefined } | undefined
  get(name: 'approval'): {
    overrideOf?(session: DshSessionLike): 'ask' | 'never' | undefined
    config?: { readonly policy?: 'ask' | 'never' }
    request(req: {
      agent: DshAgentLike
      signal?: AbortSignal
      toolName: string
      callId?: string
      reason?: string
    }): Promise<string>
  } | undefined
  get(name: 'sessions'): { get?(id: string): DshSessionLike | undefined } | undefined
  get(name: string): unknown
}

export type GuardDecision =
  | { readonly decision: 'allow'; readonly status: GmailPermissionStatus }
  | { readonly decision: 'ask'; readonly status: GmailPermissionStatus }
  | { readonly decision: 'deny'; readonly status: GmailPermissionStatus; readonly reason: string }

export class GmailPermissionDeniedError extends Error {
  readonly code: 'GMAIL_READ_ONLY' | 'GMAIL_APPROVAL_REJECTED' | 'GMAIL_NO_SESSION'
  readonly permissionStatus: GmailPermissionStatus

  constructor(
    code: 'GMAIL_READ_ONLY' | 'GMAIL_APPROVAL_REJECTED' | 'GMAIL_NO_SESSION',
    message: string,
    permissionStatus: GmailPermissionStatus,
  ) {
    super(message)
    this.name = 'GmailPermissionDeniedError'
    this.code = code
    this.permissionStatus = permissionStatus
  }
}

export function resolveSessionPermission(
  ctx: DshPermissionContextLike,
  session: DshSessionLike | undefined,
): GmailPermissionStatus {
  if (!session) {
    return {
      preset: 'none',
      sandboxMode: 'read-only',
      approvalPolicy: 'ask',
      effectiveMode: 'read-only',
      canRead: true,
      canWrite: false,
      requiresApprovalForWrite: false,
    }
  }

  let preset: string | undefined
  try {
    preset = ctx.get('permissionPresets')?.current(session)
  } catch {
    preset = undefined
  }

  let sandboxMode = 'read-only'
  try {
    const resolved = ctx.get('sandboxPolicy')?.resolve({ session })
    if (resolved?.mode) sandboxMode = resolved.mode
  } catch {
    sandboxMode = 'read-only'
  }

  let approvalPolicy: 'ask' | 'never' = 'ask'
  try {
    const approval = ctx.get('approval')
    const override = approval?.overrideOf?.(session)
    const fallback = approval?.config?.policy
    if (override === 'never' || override === 'ask') {
      approvalPolicy = override
    } else if (fallback === 'never' || fallback === 'ask') {
      approvalPolicy = fallback
    }
  } catch {
    approvalPolicy = 'ask'
  }

  if (preset === 'danger-full-access') {
    return {
      preset,
      sandboxMode,
      approvalPolicy,
      effectiveMode: 'full',
      canRead: true,
      canWrite: true,
      requiresApprovalForWrite: false,
    }
  }

  if (preset === 'auto') {
    return {
      preset,
      sandboxMode,
      approvalPolicy,
      effectiveMode: 'auto',
      canRead: true,
      canWrite: true,
      requiresApprovalForWrite: true,
    }
  }

  if (preset === 'workspace-write' || preset === 'read-only') {
    return {
      preset,
      sandboxMode,
      approvalPolicy,
      effectiveMode: 'read-only',
      canRead: true,
      canWrite: false,
      requiresApprovalForWrite: false,
    }
  }

  // `custom` or unavailable permissionPresets: derive strictly from sandboxMode + approvalPolicy.
  const effectivePreset = preset ?? 'custom'
  if (sandboxMode === 'danger-full-access') {
    if (approvalPolicy === 'never') {
      return {
        preset: effectivePreset,
        sandboxMode,
        approvalPolicy,
        effectiveMode: 'full',
        canRead: true,
        canWrite: true,
        requiresApprovalForWrite: false,
      }
    }
    return {
      preset: effectivePreset,
      sandboxMode,
      approvalPolicy,
      effectiveMode: 'auto',
      canRead: true,
      canWrite: true,
      requiresApprovalForWrite: true,
    }
  }

  return {
    preset: effectivePreset,
    sandboxMode,
    approvalPolicy,
    effectiveMode: 'read-only',
    canRead: true,
    canWrite: false,
    requiresApprovalForWrite: false,
  }
}

export function resolveSessionPermissionById(
  ctx: DshPermissionContextLike,
  sessionId: string | undefined,
): GmailPermissionStatus {
  if (!sessionId) return resolveSessionPermission(ctx, undefined)
  try {
    const session = ctx.get('sessions')?.get?.(sessionId)
    return resolveSessionPermission(ctx, session)
  } catch {
    return resolveSessionPermission(ctx, undefined)
  }
}

export function evaluateGmailAccess(
  ctx: DshPermissionContextLike,
  session: DshSessionLike | undefined,
  level: GmailAccessLevel,
): GuardDecision {
  const status = resolveSessionPermission(ctx, session)
  if (level === 'read') {
    return { decision: 'allow', status }
  }
  if (!session) {
    return {
      decision: 'deny',
      status,
      reason: 'Gmail write/destructive operations require an active DSH session with "auto" or "danger-full-access" permission.',
    }
  }
  if (status.effectiveMode === 'full') {
    return { decision: 'allow', status }
  }
  if (status.effectiveMode === 'auto') {
    return { decision: 'ask', status }
  }
  return {
    decision: 'deny',
    status,
    reason: `Gmail is currently READ-ONLY in this session (preset: "${status.preset}", sandbox: "${status.sandboxMode}"). Switch the session permission preset to "auto" (approval-gated) or "danger-full-access" to enable Gmail write/management actions.`,
  }
}

export async function enforceGmailAccess(
  ctx: DshPermissionContextLike,
  exec: DshToolExecution | undefined,
  level: GmailAccessLevel,
  toolName: string,
  actionSummary: string,
): Promise<GmailPermissionStatus> {
  const session = exec?.agent?.session
  const evaluation = evaluateGmailAccess(ctx, session, level)

  if (evaluation.decision === 'allow') {
    return evaluation.status
  }

  if (evaluation.decision === 'deny') {
    throw new GmailPermissionDeniedError(
      session ? 'GMAIL_READ_ONLY' : 'GMAIL_NO_SESSION',
      evaluation.reason,
      evaluation.status,
    )
  }

  // decision === 'ask'
  if (!exec?.agent || !session) {
    throw new GmailPermissionDeniedError(
      'GMAIL_NO_SESSION',
      'Cannot request approval without an active agent session.',
      evaluation.status,
    )
  }
  if (exec.signal?.aborted) {
    throw new GmailPermissionDeniedError(
      'GMAIL_APPROVAL_REJECTED',
      'Gmail operation was cancelled before approval completed.',
      evaluation.status,
    )
  }

  const approval = ctx.get('approval')
  if (!approval?.request) {
    throw new GmailPermissionDeniedError(
      'GMAIL_APPROVAL_REJECTED',
      'DSH approval service is unavailable; write operation denied fail-closed.',
      evaluation.status,
    )
  }

  const prefix = level === 'destructive'
    ? '[IRREVERSIBLE PERMANENT DELETE / 不可恢复永久删除] '
    : '[Gmail Write / 邮箱写入操作] '

  const outcome = await approval.request({
    agent: exec.agent,
    signal: exec.signal,
    toolName,
    callId: exec.callId,
    reason: `${prefix}${actionSummary}`,
  })

  if (outcome !== 'allowed-once') {
    throw new GmailPermissionDeniedError(
      'GMAIL_APPROVAL_REJECTED',
      `Gmail operation "${toolName}" was not approved (outcome: ${outcome}).`,
      evaluation.status,
    )
  }

  return evaluation.status
}
