import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PDF_SNIP_USER_TEXT_ID,
  fileAddressFor,
  pdfSnipReferenceRule,
  resolveWorkspacePath,
} from '../src/user-text-rule.ts'

test('pdfSnipReferenceRule matches single and multi-page PDF/Office references in sent text', () => {
  const text = '[assets/papers/K12-KGraph/K12-KGraph.pdf p.4] 这张图片说了什么，再对比 [docs/讲义 2.docx p.12-13]'

  const first = pdfSnipReferenceRule.match(text, 0)
  assert.deepEqual(first, {
    id: PDF_SNIP_USER_TEXT_ID,
    start: 0,
    end: 45,
    data: {
      path: 'assets/papers/K12-KGraph/K12-KGraph.pdf',
      pageTag: 'p.4',
      firstPage: 4,
      label: 'K12-KGraph.pdf p.4',
    },
  })

  const second = pdfSnipReferenceRule.match(text, first!.end)
  assert.deepEqual(second, {
    id: PDF_SNIP_USER_TEXT_ID,
    start: text.indexOf('[docs/'),
    end: text.length,
    data: {
      path: 'docs/讲义 2.docx',
      pageTag: 'p.12-13',
      firstPage: 12,
      label: '讲义 2.docx p.12-13',
    },
  })

  assert.equal(pdfSnipReferenceRule.match(text, second!.end), undefined)
})

test('pdfSnipReferenceRule ignores non-PDF/Office bracketed text', () => {
  assert.equal(pdfSnipReferenceRule.match('[not a ref] [image.png p.1] [broken p.0]', 0), undefined)
  assert.equal(pdfSnipReferenceRule.match('plain text without brackets', 0), undefined)
})

test('fileAddressFor and resolveWorkspacePath build valid DSH session resource URIs', () => {
  assert.equal(
    fileAddressFor('s1', '/ws/study', 'assets/papers/K12-KGraph/K12-KGraph.pdf'),
    'dsh-resource://file/session/s1/assets/papers/K12-KGraph/K12-KGraph.pdf',
  )
  assert.equal(
    fileAddressFor('s1', '/ws/study', '/ws/study/docs/a b.pdf'),
    'dsh-resource://file/session/s1/docs/a%20b.pdf',
  )
  assert.equal(
    resolveWorkspacePath('/ws/study', 'assets/papers/a.pdf'),
    '/ws/study/assets/papers/a.pdf',
  )
})
