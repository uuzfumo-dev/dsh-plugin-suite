import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  findNextGmailRef,
  formatGmailRef,
  parseGmailRefTag,
} from '../src/shared/ref-format.ts'
import { GMAIL_USER_TEXT_ID, gmailReferenceRule } from '../src/client/user-text-rule.ts'

describe('Gmail reference formatting & user-text rule', () => {
  it('round-trips single message reference', () => {
    const formatted = formatGmailRef({
      kind: 'message',
      account: 'alice@gmail.com',
      messageId: '18c9f001',
      threadId: '18c9e900',
      subject: 'Q4 预算确认 [紧急] | 财务部',
      from: 'Bob <bob@corp.com>',
      date: '2026-12-18',
    })
    assert.match(formatted.label, /^Gmail: /)
    const parsed = parseGmailRefTag(formatted.modelText)
    assert.ok(parsed)
    assert.equal(parsed.kind, 'message')
    assert.equal(parsed.account, 'alice@gmail.com')
    assert.equal(parsed.messageId, '18c9f001')
    assert.equal(parsed.threadId, '18c9e900')
    assert.equal(parsed.from, 'Bob <bob@corp.com>')
    assert.equal(parsed.date, '2026-12-18')
  })

  it('round-trips thread reference', () => {
    const formatted = formatGmailRef({
      kind: 'thread',
      account: 'work@gmail.com',
      threadId: 'thr-778',
      count: 5,
      subject: 'Design Review',
      participants: ['Alice', 'Bob'],
    })
    assert.equal(formatted.label, 'Gmail会话(5): Design Review')
    const parsed = parseGmailRefTag(formatted.modelText)
    assert.ok(parsed)
    assert.equal(parsed.kind, 'thread')
    assert.equal(parsed.threadId, 'thr-778')
    assert.equal(parsed.count, 5)
    assert.equal(parsed.participants, 'Alice, Bob')
  })

  it('round-trips attachment reference', () => {
    const formatted = formatGmailRef({
      kind: 'attachment',
      account: 'work@gmail.com',
      messageId: 'msg-10',
      threadId: 'thr-10',
      attachmentId: 'ANGjdJ8_xyz',
      filename: 'contract-2026.pdf',
      subject: 'Signed Contract',
    })
    assert.equal(formatted.label, 'Gmail附件: contract-2026.pdf')
    const parsed = parseGmailRefTag(formatted.modelText)
    assert.ok(parsed)
    assert.equal(parsed.kind, 'attachment')
    assert.equal(parsed.messageId, 'msg-10')
    assert.equal(parsed.threadId, 'thr-10')
    assert.equal(parsed.attachmentId, 'ANGjdJ8_xyz')
    assert.equal(parsed.filename, 'contract-2026.pdf')
  })

  it('matches multiple references inside user text and ignores invalid tags', () => {
    const ref1 = formatGmailRef({
      kind: 'message',
      account: 'a@gmail.com',
      messageId: 'm1',
      threadId: 't1',
      subject: 'Hello',
    }).modelText
    const ref2 = formatGmailRef({
      kind: 'thread',
      account: 'b@gmail.com',
      threadId: 't2',
      count: 2,
      subject: 'World',
    }).modelText

    const text = `请帮我对比 [gmail:not-an-email msg:x] 和 ${ref1} 以及 ${ref2} 的差异`
    const first = gmailReferenceRule.match(text, 0)
    assert.ok(first)
    assert.equal(first.id, GMAIL_USER_TEXT_ID)
    assert.equal(first.data.messageId, 'm1')

    const second = gmailReferenceRule.match(text, first.end)
    assert.ok(second)
    assert.equal(second.data.threadId, 't2')

    const none = gmailReferenceRule.match(text, second.end)
    assert.equal(none, undefined)
  })

  it('handles unclosed tags with long whitespace runs without quadratic backtracking', () => {
    const start = performance.now()
    const result = findNextGmailRef(`[gmail:alice@gmail.com${' '.repeat(50_000)}`)
    assert.equal(result, undefined)
    assert.ok(performance.now() - start < 100)
  })
})
