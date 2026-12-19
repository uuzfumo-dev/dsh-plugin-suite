import test from 'node:test'
import assert from 'node:assert/strict'
import { buildMultipart, sanitizeFileName } from '../lib/multipart.js'

test('buildMultipart encodes both required fields and preserves bytes', async () => {
  const bytes = new Uint8Array([0, 1, 2, 255, 10, 13])
  const { body, contentType } = buildMultipart({
    purpose: 'rich_layout_recognition',
    fileName: '测试 文档.pdf',
    mimeType: 'application/pdf',
    bytes,
    boundary: '----dsh-ocr-test',
  })
  assert.equal(contentType, 'multipart/form-data; boundary=----dsh-ocr-test')
  const form = await new Response(body, { headers: { 'content-type': contentType } }).formData()
  assert.equal(form.get('purpose'), 'rich_layout_recognition')
  const file = form.get('file')
  assert.ok(file instanceof File)
  assert.equal(file.name, '测试 文档.pdf')
  assert.equal(file.type, 'application/pdf')
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes)
})

test('sanitizeFileName strips directories and header-breaking characters', () => {
  assert.equal(sanitizeFileName('..\\..\\etc\\passwd'), 'passwd')
  assert.equal(sanitizeFileName('a"b\r\nc.pdf'), 'a_b__c.pdf')
  assert.equal(sanitizeFileName(''), 'upload.bin')
})

test('multipart body has exactly two parts and a closing boundary', () => {
  const { body } = buildMultipart({
    purpose: 'text_recognition',
    fileName: 'x.png',
    mimeType: 'image/png',
    bytes: new Uint8Array([1]),
    boundary: '----b',
  })
  const text = Buffer.from(body).toString('latin1')
  assert.equal((text.match(/name="purpose"/gu) ?? []).length, 1)
  assert.equal((text.match(/name="file"/gu) ?? []).length, 1)
  assert.ok(text.endsWith('\r\n------b--\r\n'))
})
