import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildRawMimeMessage,
  buildReplyAddressing,
  decodeBase64UrlUtf8,
  encodeAddressHeader,
  encodeBase64Url,
  encodeMimeWord,
  parseGmailPayload,
} from '../src/host/mime.ts'
import {
  htmlToReadableText,
  sanitizeHtmlForSandbox,
  sliceBodyText,
} from '../src/host/sanitize.ts'

describe('MIME encoding and Gmail payload parsing', () => {
  it('encodes Chinese and Emoji headers with RFC 2047 UTF-8 Base64', () => {
    const encoded = encodeMimeWord('项目周报 🚀 2026年12月')
    assert.match(encoded, /^=\?UTF-8\?B\?/)
    assert.equal(encodeMimeWord('Plain ASCII Subject'), 'Plain ASCII Subject')

    const addr = encodeAddressHeader('张三 <zhangsan@example.com>, "Alice, Smith" <alice@example.com>')
    assert.match(addr, /=\?UTF-8\?B\?.*<zhangsan@example\.com>/)
    assert.match(addr, /<alice@example\.com>/)
  })

  it('builds multipart/mixed + multipart/alternative MIME with attachments and reply headers', () => {
    const built = buildRawMimeMessage({
      from: '我 <me@gmail.com>',
      to: '测试用户 <user@example.com>',
      cc: 'cc@example.com',
      subject: '测试主题：附件与中文',
      textBody: '你好，这是纯文本正文。',
      htmlBody: '<p>你好，这是 <b>HTML</b> 正文。</p>',
      inReplyTo: '<msg-001@example.com>',
      references: '<msg-000@example.com> <msg-001@example.com>',
      attachments: [
        {
          filename: '季度报告.pdf',
          mimeType: 'application/pdf',
          content: Buffer.from('%PDF-1.4 mock'),
        },
      ],
    })

    assert.match(built.raw, /Content-Type: multipart\/mixed;/)
    assert.match(built.raw, /Content-Type: multipart\/alternative;/)
    assert.match(built.raw, /In-Reply-To: <msg-001@example\.com>/)
    assert.match(built.raw, /References: <msg-000@example\.com> <msg-001@example\.com>/)
    assert.match(built.raw, /filename\*=UTF-8''%E5%AD%A3%E5%BA%A6%E6%8A%A5%E5%91%8A\.pdf/)

    // Verify base64url round-trip
    assert.equal(decodeBase64UrlUtf8(built.encoded), built.raw)
  })

  it('parses nested multipart payloads with text, html, inline image, and regular attachment', () => {
    const parsed = parseGmailPayload({
      mimeType: 'multipart/mixed',
      parts: [
        {
          mimeType: 'multipart/alternative',
          parts: [
            { mimeType: 'text/plain', body: { data: encodeBase64Url('纯文本内容') } },
            { mimeType: 'text/html', body: { data: encodeBase64Url('<div>HTML <b>内容</b></div>') } },
          ],
        },
        {
          mimeType: 'image/png',
          filename: 'logo.png',
          headers: [
            { name: 'Content-Disposition', value: 'inline; filename="logo.png"' },
            { name: 'Content-ID', value: '<cid-logo@example>' },
          ],
          body: { attachmentId: 'att-inline', size: 2048 },
        },
        {
          mimeType: 'application/pdf',
          filename: 'invoice.pdf',
          headers: [{ name: 'Content-Disposition', value: 'attachment; filename="invoice.pdf"' }],
          body: { attachmentId: 'att-pdf', size: 12345 },
        },
      ],
    })

    assert.equal(parsed.textBody, '纯文本内容')
    assert.equal(parsed.htmlBody, '<div>HTML <b>内容</b></div>')
    assert.equal(parsed.attachments.length, 2)
    assert.equal(parsed.attachments[0].isInline, true)
    assert.equal(parsed.attachments[0].contentId, 'cid-logo@example')
    assert.equal(parsed.attachments[1].filename, 'invoice.pdf')
    assert.equal(parsed.attachments[1].isInline, false)
  })

  it('builds Reply and Reply All addressing deduplicating self', () => {
    const headers = {
      from: 'Alice <alice@example.com>',
      to: 'Me <me@gmail.com>, Bob <bob@example.com>',
      cc: 'Carol <carol@example.com>, alice@example.com',
      subject: 'Project Sync',
      messageId: '<m-9@example.com>',
      references: '<m-1@example.com>',
    }
    const reply = buildReplyAddressing(headers, 'me@gmail.com', false)
    assert.equal(reply.to, 'Alice <alice@example.com>')
    assert.equal(reply.cc, undefined)
    assert.equal(reply.subject, 'Re: Project Sync')
    assert.equal(reply.inReplyTo, '<m-9@example.com>')
    assert.equal(reply.references, '<m-1@example.com> <m-9@example.com>')

    const replyAll = buildReplyAddressing(headers, 'me@gmail.com', true)
    assert.equal(replyAll.to, 'Alice <alice@example.com>')
    assert.equal(replyAll.cc, 'Bob <bob@example.com>, Carol <carol@example.com>')
  })

  it('sanitizes HTML for sandbox and converts HTML to readable text + slices safely', () => {
    const dirty = '<script>alert(1)</script><p onclick="evil()">Hello &amp; <a href="https://example.com">World</a></p><img src="https://tracker.evil/pixel.gif" />'
    const text = htmlToReadableText(dirty)
    assert.equal(text, 'Hello & World (https://example.com)')

    const blocked = sanitizeHtmlForSandbox(dirty, false)
    assert.doesNotMatch(blocked, /<script/i)
    assert.doesNotMatch(blocked, /onclick=/i)
    assert.doesNotMatch(blocked, /https:\/\/tracker\.evil/)
    assert.match(blocked, /img-src data:/)

    const allowed = sanitizeHtmlForSandbox(dirty, true)
    assert.match(allowed, /https:\/\/tracker\.evil\/pixel\.gif/)

    const page1 = sliceBodyText('abcdefghij', 200, 0)
    assert.equal(page1.truncated, false)
    assert.equal(page1.text, 'abcdefghij')

    const longStr = 'x'.repeat(500)
    const sliced = sliceBodyText(longStr, 250, 0)
    assert.equal(sliced.truncated, true)
    assert.equal(sliced.text.length, 250)
    assert.equal(sliced.nextOffset, 250)
  })
})
