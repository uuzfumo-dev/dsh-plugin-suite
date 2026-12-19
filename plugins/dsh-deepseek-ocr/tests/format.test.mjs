import test from 'node:test'
import assert from 'node:assert/strict'
import {
  filterPages, parsePageSelection, stripLayoutMarkers, validateOcrResult,
} from '../lib/format.js'

test('stripLayoutMarkers removes documented ref and box markers', () => {
  const raw = '<｜ref｜>标题<｜/ref｜><｜box｜>[[52, 40, 948, 96]]<｜/box｜>\n正文第二行'
  assert.equal(stripLayoutMarkers(raw), '标题\n正文第二行')
})

test('stripLayoutMarkers accepts ASCII vertical bars', () => {
  const raw = '<|ref|>A<|/ref|><|box|>[[0, 0, 1, 1]]<|/box|> B'
  assert.equal(stripLayoutMarkers(raw), 'A B')
})

test('stripLayoutMarkers leaves ordinary prose intact', () => {
  assert.equal(stripLayoutMarkers('  hello world  '), 'hello world')
})

test('parsePageSelection handles ranges, duplicates, and full-width commas', () => {
  const parsed = parsePageSelection('1-3，3, 7')
  assert.equal(parsed.ok, true)
  assert.deepEqual([...parsed.pages], [1, 2, 3, 7])
  assert.equal(parsePageSelection(undefined).pages, null)
})

test('parsePageSelection rejects malformed and out-of-range selections', () => {
  for (const value of ['', '0', '5-3', '1-', 'a', '1,,2', '1001']) {
    const parsed = parsePageSelection(value)
    assert.equal(parsed.ok, false, `expected ${JSON.stringify(value)} to fail`)
  }
})

test('filterPages rejects pages the document does not have', () => {
  const pages = [{ index: 0 }, { index: 1 }]
  const filtered = filterPages(pages, new Set([1, 3]))
  assert.equal(filtered.ok, false)
  assert.match(filtered.reason, /page\(s\) 3/)
})

test('filterPages keeps selected pages and their original indices', () => {
  const pages = [{ index: 0, text: 'a' }, { index: 1, text: 'b' }, { index: 2, text: 'c' }]
  const filtered = filterPages(pages, new Set([1, 3]))
  assert.equal(filtered.ok, true)
  assert.deepEqual(filtered.pages.map(page => page.index), [0, 2])
})

function validResult(overrides = {}) {
  return {
    id: 'ocr-test',
    object: 'ocr.result',
    created: 1762790000,
    purpose: 'text_recognition',
    page_count: 2,
    pages: [
      { index: 0, text: 'first', finish_reason: 'stop' },
      { index: 1, text: 'second', finish_reason: 'length' },
    ],
    usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 },
    ...overrides,
  }
}

test('validateOcrResult normalizes a documented result', () => {
  const checked = validateOcrResult(validResult())
  assert.equal(checked.ok, true)
  assert.equal(checked.value.pageCount, 2)
  assert.deepEqual(checked.value.usage, { inputTokens: 10, outputTokens: 4, totalTokens: 14 })
  assert.equal(checked.value.pages[1].finishReason, 'length')
})

test('validateOcrResult rejects shape drift with a locatable reason', () => {
  const cases = [
    [validResult({ object: 'chat.completion' }), /object is/],
    [validResult({ page_count: 3 }), /page_count is 3/],
    [validResult({ page_count: 1, pages: [{ index: 1, text: 'x', finish_reason: 'stop' }] }), /sequential/],
    [validResult({ page_count: 1, pages: [{ index: 0, text: 'x', finish_reason: 'other' }] }), /finish_reason/],
    [validResult({ usage: { input_tokens: 1 } }), /usage\.output_tokens/],
    [validResult({ id: '' }), /id is not/],
  ]
  for (const [value, pattern] of cases) {
    const checked = validateOcrResult(value)
    assert.equal(checked.ok, false)
    assert.match(checked.reason, pattern)
  }
})
