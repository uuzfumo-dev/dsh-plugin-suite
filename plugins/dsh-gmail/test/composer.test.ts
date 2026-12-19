import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  appendOffset,
  deliverBulkGmailQuotes,
  deliverGmailAttachmentQuote,
  deliverGmailQuote,
  foldClipboardOffset,
} from '../src/client/composer.ts'
import type { DshClientContext, InputSnapshot, ReferenceInsertPayload } from '../src/client/types.ts'

describe('Composer click-to-quote chip insertion & fallback', () => {
  it('folds clipboard offsets accurately with existing chips and claimed slash commands', () => {
    const draft = 'Check [gmail:a@b.com msg:1] please'
    const occurrences = [{ offset: 6, length: 21 }]
    // Clipboard length is 34; chip of len 21 collapses to 1 placeholder => shrink = 20 => detect len = 14
    assert.equal(foldClipboardOffset(draft, occurrences, draft.length), 14)

    const claimed: InputSnapshot = {
      draft: '/plan review [gmail:a@b.com msg:1]',
      phase: 'claimed',
      claim: { token: '/plan' },
      occurrences: [{ offset: 13, length: 21 }],
    }
    // '/plan' -> 1, ' review ' -> 8, chip -> 1 => 10
    assert.equal(appendOffset(claimed), 10)
  })

  it('inserts structured reference chip with leading space when draft is non-empty', async () => {
    let snapshot: InputSnapshot = {
      draft: '帮我看下这封邮件',
      draftRev: 3,
      phase: 'plain',
      occurrences: [],
    }
    const insertedRefs: Array<{ ref: ReferenceInsertPayload; span: { start: number; end: number; draftRev: number } }> = []
    let focused = false

    const sessionsMock = {
      scope: () => ({
        emit(event: string, payload: any) {
          if (event === 'slash/input-insert-text') {
            snapshot = { ...snapshot, draft: snapshot.draft + payload.text, draftRev: (snapshot.draftRev ?? 0) + 1 }
          }
        },
      }),
      binding: () => ({ session: { getSnapshot: () => ({ subagent: null }) } }),
    }
    const ctx: DshClientContext = {
      slots: {} as any,
      effect() {},
      get(name: string): any {
        if (name === 'sessions') return sessionsMock
        if (name === 'conversation') {
          return {
            input: {
              for: () => ({
                state: { getSnapshot: () => snapshot },
                insertReference(ref: ReferenceInsertPayload, span: { start: number; end: number; draftRev: number }) {
                  insertedRefs.push({ ref, span })
                  snapshot = { ...snapshot, draftRev: (snapshot.draftRev ?? 0) + 1 }
                  return true
                },
                focus() { focused = true },
              }),
            },
          }
        }
        return undefined
      },
    }

    const res = await deliverGmailQuote(ctx, 's-1', {
      kind: 'message',
      account: 'me@gmail.com',
      messageId: 'm-100',
      threadId: 't-100',
      subject: 'Invoice #42',
      from: 'Billing',
    })

    assert.equal(res.mode, 'inserted')
    assert.equal(res.chipInserted, true)
    assert.equal(focused, true)
    assert.equal(insertedRefs.length, 1)
    assert.equal(insertedRefs[0].ref.source, 'reference')
    assert.equal(insertedRefs[0].span.draftRev, 4)
    assert.equal(insertedRefs[0].span.start, 9) // 8 chars + 1 inserted space
  })

  it('falls back to clipboard when session is read-only or composer is locked', async () => {
    let copiedText = ''
    const readonlyCtx: DshClientContext = {
      slots: {} as any,
      effect() {},
      get(name: string): any {
        if (name === 'sessions') {
          return {
            scope: () => ({}),
            binding: () => ({
              session: {
                getSnapshot: () => ({
                  subagent: { address: { mode: 'detached' }, parentAvailable: false },
                }),
              },
            }),
          }
        }
        if (name === 'conversation') {
          return {
            input: { for: () => ({ state: { getSnapshot: () => ({ draft: '', draftRev: 1, phase: 'plain' }) } }) },
          }
        }
        return undefined
      },
    }

    const res = await deliverGmailQuote(
      readonlyCtx,
      's-ro',
      { kind: 'thread', account: 'me@gmail.com', threadId: 't-9', count: 3, subject: 'Sync' },
      async text => {
        copiedText = text
        return true
      },
    )

    assert.equal(res.mode, 'clipboard')
    assert.equal(res.reason, 'session-readonly')
    assert.match(copiedText, /^\[gmail:me@gmail\.com thread:t-9 count:3/)
  })

  it('attaches file draft and inserts attachment chip, releasing drafts if refused', async () => {
    let addedIds: readonly string[] = []
    let released = false

    const makeCtx = (acceptAttachment: boolean): DshClientContext => ({
      slots: {} as any,
      effect() {},
      get(name: string): any {
        if (name === 'sessions') {
          return {
            scope: () => ({}),
            binding: () => ({ session: { getSnapshot: () => ({ subagent: null }) } }),
          }
        }
        if (name === 'conversation') {
          return {
            createDrafts: () => [{ id: 'draft-att-1' }],
            releaseDraftAttachments: () => { released = true },
            input: {
              for: () => ({
                state: { getSnapshot: () => ({ draft: '', draftRev: 1, phase: 'plain' }) },
                addAttachments: (ids: readonly string[]) => {
                  addedIds = ids
                  return acceptAttachment
                },
                insertReference: () => true,
              }),
            },
          }
        }
        return undefined
      },
    })

    const file = new File(['hello'], 'report.txt', { type: 'text/plain' })
    const ok = await deliverGmailAttachmentQuote(
      makeCtx(true),
      's-1',
      {
        kind: 'attachment',
        account: 'me@gmail.com',
        messageId: 'm-1',
        threadId: 't-1',
        attachmentId: 'att-1',
        filename: 'report.txt',
      },
      file,
    )
    assert.equal(ok.mode, 'attached')
    assert.equal(ok.chipInserted, true)
    assert.deepEqual(addedIds, ['draft-att-1'])

    const refused = await deliverGmailAttachmentQuote(
      makeCtx(false),
      's-1',
      {
        kind: 'attachment',
        account: 'me@gmail.com',
        messageId: 'm-1',
        attachmentId: 'att-1',
        filename: 'report.txt',
      },
      file,
    )
    assert.equal(released, true)
    assert.equal(refused.mode, 'inserted')
  })

  it('bulk quotes multiple threads', async () => {
    let count = 0
    const ctx: DshClientContext = {
      slots: {} as any,
      effect() {},
      get(name: string): any {
        if (name === 'sessions') {
          return {
            scope: () => ({}),
            binding: () => ({ session: { getSnapshot: () => ({ subagent: null }) } }),
          }
        }
        if (name === 'conversation') {
          return {
            input: {
              for: () => ({
                state: { getSnapshot: () => ({ draft: '', draftRev: count + 1, phase: 'plain' }) },
                insertReference: () => { count++; return true },
              }),
            },
          }
        }
        return undefined
      },
    }

    const res = await deliverBulkGmailQuotes(ctx, 's-1', [
      { kind: 'thread', account: 'a@gmail.com', threadId: 't-1', count: 1, subject: 'One' },
      { kind: 'thread', account: 'a@gmail.com', threadId: 't-2', count: 2, subject: 'Two' },
    ])
    assert.equal(res.insertedCount, 2)
    assert.equal(res.total, 2)
  })
})
