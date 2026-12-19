import assert from 'node:assert/strict'
import test from 'node:test'
import {
  findAllPluginRefs,
  findNextPluginRef,
  formatPluginRef,
  formatPluginRefClipboardText,
  parsePluginRefTag,
} from '../src/shared/ref-format.ts'
import { PLUGIN_REF_USER_TEXT_ID, pluginRefUserTextRule } from '../src/client/user-text-rule.ts'

test('formatPluginRef and parsePluginRefTag round-trip cleanly', () => {
  const formatted = formatPluginRef({ pluginId: 'dsh-gmail', displayName: 'Gmail' })
  assert.equal(formatted.marker, '[dsh-plugin:dsh-gmail | Gmail]')
  assert.equal(formatted.label, 'Gmail')
  assert.equal(formatted.clipboardText, '@Gmail')

  const parsed = parsePluginRefTag(formatted.marker)
  assert.ok(parsed)
  assert.equal(parsed.pluginId, 'dsh-gmail')
  assert.equal(parsed.displayName, 'Gmail')
  assert.equal(parsed.clipboardText, '@Gmail')
  assert.equal(formatPluginRefClipboardText(formatted.marker), '@Gmail')
})

test('formatPluginRef sanitizes brackets, pipes, and newlines in displayName', () => {
  const formatted = formatPluginRef({
    pluginId: 'dsh-bdpan',
    displayName: 'Baidu [Netdisk] | Drive\nLine2',
  })
  assert.equal(formatted.marker, '[dsh-plugin:dsh-bdpan | Baidu Netdisk Drive Line2]')
  const parsed = parsePluginRefTag(formatted.marker)
  assert.ok(parsed)
  assert.equal(parsed.pluginId, 'dsh-bdpan')
  assert.equal(parsed.displayName, 'Baidu Netdisk Drive Line2')
})

test('AC-3: plain text @mentions and email addresses never match structured plugin refs', () => {
  const samples = [
    '联系我 alice@gmail.com 请查收',
    '@Gmail 帮我总结最近的邮件',
    '@dsh-gmail list emails',
    'user@domain.com and @bdpan and [not-a-plugin:foo | bar]',
    '[dsh-plugin:bad id | Name]',
    '[dsh-plugin:a | b | c]',
    '[dsh-plugin:a |\nName]',
  ]
  for (const text of samples) {
    assert.deepEqual(findAllPluginRefs(text), [], `Expected no matches for: ${text}`)
    assert.equal(findNextPluginRef(text, 0), undefined)
  }
})

test('findAllPluginRefs and pluginRefUserTextRule locate multiple structured refs with exact offsets', () => {
  const text = '请用 [dsh-plugin:dsh-gmail | Gmail] 和 [dsh-plugin:dsh-bdpan | 百度网盘] 处理一下'
  const all = findAllPluginRefs(text)
  assert.equal(all.length, 2)
  assert.equal(all[0]?.pluginId, 'dsh-gmail')
  assert.equal(all[0]?.displayName, 'Gmail')
  assert.equal(all[1]?.pluginId, 'dsh-bdpan')
  assert.equal(all[1]?.displayName, '百度网盘')

  const first = pluginRefUserTextRule.match(text, 0)
  assert.ok(first)
  assert.equal(first.id, PLUGIN_REF_USER_TEXT_ID)
  assert.equal(text.slice(first.start, first.end), '[dsh-plugin:dsh-gmail | Gmail]')
  assert.equal(first.data.pluginId, 'dsh-gmail')

  const second = pluginRefUserTextRule.match(text, first.end)
  assert.ok(second)
  assert.equal(text.slice(second.start, second.end), '[dsh-plugin:dsh-bdpan | 百度网盘]')
  assert.equal(second.data.pluginId, 'dsh-bdpan')

  assert.equal(pluginRefUserTextRule.match(text, second.end), undefined)
})
