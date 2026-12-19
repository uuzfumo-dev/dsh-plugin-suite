import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  enforceGmailAccess,
  evaluateGmailAccess,
  GmailPermissionDeniedError,
  resolveSessionPermission,
  resolveSessionPermissionById,
  type DshPermissionContextLike,
  type DshToolExecution,
} from '../src/host/permission-guard.ts'
import { buildGmailToolSpecs, toLosslessJson } from '../src/host/tools.ts'
import type { GmailClient } from '../src/host/gmail-client.ts'
import type { GmailStore } from '../src/host/store.ts'

function mockCtx(opts: {
  preset?: string
  sandboxMode?: string
  approvalOverride?: 'ask' | 'never'
  approvalDefault?: 'ask' | 'never'
  approvalOutcome?: string
  hasApproval?: boolean
  sessions?: Record<string, { id: string }>
}): { ctx: DshPermissionContextLike; approvalCalls: Array<{ toolName: string; reason?: string }> } {
  const approvalCalls: Array<{ toolName: string; reason?: string }> = []
  const ctx: DshPermissionContextLike = {
    get(name: string): any {
      if (name === 'permissionPresets' && opts.preset !== undefined) {
        return { current: () => opts.preset }
      }
      if (name === 'sandboxPolicy' && opts.sandboxMode !== undefined) {
        return { resolve: () => ({ mode: opts.sandboxMode }) }
      }
      if (name === 'approval' && opts.hasApproval !== false) {
        return {
          config: { policy: opts.approvalDefault ?? 'ask' },
          overrideOf: () => opts.approvalOverride,
          async request(req: { toolName: string; reason?: string }) {
            approvalCalls.push({ toolName: req.toolName, reason: req.reason })
            return opts.approvalOutcome ?? 'rejected'
          },
        }
      }
      if (name === 'sessions' && opts.sessions) {
        return { get: (id: string) => opts.sessions?.[id] }
      }
      return undefined
    },
  }
  return { ctx, approvalCalls }
}

const fakeExec = (sessionId = 's-1'): DshToolExecution => ({
  agent: { id: 'agent-1', session: { id: sessionId } },
  callId: 'call-1',
  signal: new AbortController().signal,
})

describe('permission-guard matrix', () => {
  it('allows read, write, and destructive directly in danger-full-access', async () => {
    const { ctx, approvalCalls } = mockCtx({
      preset: 'danger-full-access',
      sandboxMode: 'danger-full-access',
      approvalOverride: 'never',
    })
    for (const level of ['read', 'write', 'destructive'] as const) {
      const status = await enforceGmailAccess(ctx, fakeExec(), level, 'gmail_send', 'send')
      assert.equal(status.effectiveMode, 'full')
    }
    assert.equal(approvalCalls.length, 0)
  })

  it('allows read directly and routes write/destructive through approval in auto mode', async () => {
    const { ctx, approvalCalls } = mockCtx({
      preset: 'auto',
      sandboxMode: 'danger-full-access',
      approvalOverride: 'ask',
      approvalOutcome: 'allowed-once',
    })

    await enforceGmailAccess(ctx, fakeExec(), 'read', 'gmail_search', 'search')
    assert.equal(approvalCalls.length, 0)

    await enforceGmailAccess(ctx, fakeExec(), 'write', 'gmail_send', 'send mail')
    assert.equal(approvalCalls.length, 1)
    assert.equal(approvalCalls[0].toolName, 'gmail_send')

    await enforceGmailAccess(ctx, fakeExec(), 'destructive', 'gmail_delete_messages', 'delete 2 msgs')
    assert.equal(approvalCalls.length, 2)
    assert.match(approvalCalls[1].reason ?? '', /IRREVERSIBLE PERMANENT DELETE/)
  })

  it('denies write in auto mode when approval is rejected or unavailable', async () => {
    const { ctx: rejectedCtx } = mockCtx({
      preset: 'auto',
      sandboxMode: 'danger-full-access',
      approvalOutcome: 'rejected',
    })
    await assert.rejects(
      () => enforceGmailAccess(rejectedCtx, fakeExec(), 'write', 'gmail_send', 'send'),
      (err: unknown) => err instanceof GmailPermissionDeniedError && err.code === 'GMAIL_APPROVAL_REJECTED',
    )

    const { ctx: noApprovalCtx } = mockCtx({
      preset: 'auto',
      sandboxMode: 'danger-full-access',
      hasApproval: false,
    })
    await assert.rejects(
      () => enforceGmailAccess(noApprovalCtx, fakeExec(), 'write', 'gmail_send', 'send'),
      (err: unknown) => err instanceof GmailPermissionDeniedError && err.code === 'GMAIL_APPROVAL_REJECTED',
    )
  })

  it('hard-denies write and destructive without prompting in workspace-write and read-only', async () => {
    for (const preset of ['workspace-write', 'read-only']) {
      const { ctx, approvalCalls } = mockCtx({
        preset,
        sandboxMode: preset,
        approvalOutcome: 'allowed-once',
      })
      const readStatus = await enforceGmailAccess(ctx, fakeExec(), 'read', 'gmail_get_message', 'read')
      assert.equal(readStatus.effectiveMode, 'read-only')

      for (const level of ['write', 'destructive'] as const) {
        await assert.rejects(
          () => enforceGmailAccess(ctx, fakeExec(), level, 'gmail_send', 'send'),
          (err: unknown) => err instanceof GmailPermissionDeniedError && err.code === 'GMAIL_READ_ONLY',
        )
      }
      assert.equal(approvalCalls.length, 0)
    }
  })

  it('handles custom derived state according to sandboxMode + approvalPolicy', () => {
    const { ctx: fullCustom } = mockCtx({
      preset: 'custom',
      sandboxMode: 'danger-full-access',
      approvalOverride: 'never',
    })
    assert.equal(evaluateGmailAccess(fullCustom, { id: 's' }, 'write').decision, 'allow')

    const { ctx: askCustom } = mockCtx({
      preset: 'custom',
      sandboxMode: 'danger-full-access',
      approvalOverride: 'ask',
    })
    assert.equal(evaluateGmailAccess(askCustom, { id: 's' }, 'write').decision, 'ask')

    const { ctx: restrictedCustom } = mockCtx({
      preset: 'custom',
      sandboxMode: 'workspace-write',
      approvalOverride: 'never',
    })
    assert.equal(evaluateGmailAccess(restrictedCustom, { id: 's' }, 'write').decision, 'deny')
  })

  it('fails closed for write when session is missing', async () => {
    const { ctx } = mockCtx({ preset: 'danger-full-access', sandboxMode: 'danger-full-access' })
    const status = resolveSessionPermission(ctx, undefined)
    assert.equal(status.effectiveMode, 'read-only')
    assert.equal(status.canWrite, false)

    await assert.rejects(
      () => enforceGmailAccess(ctx, {}, 'write', 'gmail_send', 'send'),
      (err: unknown) => err instanceof GmailPermissionDeniedError && err.code === 'GMAIL_NO_SESSION',
    )
  })

  it('resolves session permission by sessionId via ctx.sessions.get', () => {
    const { ctx } = mockCtx({
      preset: 'auto',
      sandboxMode: 'danger-full-access',
      sessions: { 'sess-42': { id: 'sess-42' } },
    })
    const live = resolveSessionPermissionById(ctx, 'sess-42')
    assert.equal(live.effectiveMode, 'auto')
    const missing = resolveSessionPermissionById(ctx, 'missing')
    assert.equal(missing.effectiveMode, 'read-only')
  })

  it('registers exactly 22 tools (10 read + 11 write + 1 destructive)', () => {
    const { ctx } = mockCtx({ preset: 'read-only' })
    const specs = buildGmailToolSpecs(ctx, {} as GmailStore, {} as GmailClient)
    assert.equal(specs.length, 22)
    assert.equal(specs.filter(s => s.level === 'read').length, 10)
    assert.equal(specs.filter(s => s.level === 'write').length, 11)
    assert.equal(specs.filter(s => s.level === 'destructive').length, 1)
  })

  it('normalizes tool return payloads to strict lossless JSON (strips undefined, -0, NaN)', () => {
    const normalized = toLosslessJson({
      id: 'm1',
      cc: undefined,
      nextPageToken: undefined,
      negZero: -0,
      badNum: Number.NaN,
      nested: {
        ok: true,
        missing: undefined,
        arr: [1, undefined, { a: undefined, b: 'x' }],
      },
    }) as Record<string, any>

    assert.equal('cc' in normalized, false)
    assert.equal('nextPageToken' in normalized, false)
    assert.equal(Object.is(normalized.negZero, 0), true)
    assert.equal(normalized.badNum, null)
    assert.equal('missing' in normalized.nested, false)
    assert.deepEqual(normalized.nested.arr, [1, null, { b: 'x' }])
  })
})
