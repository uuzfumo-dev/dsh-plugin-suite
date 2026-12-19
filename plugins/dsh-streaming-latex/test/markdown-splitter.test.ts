import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { hasPotentialCompletedMath, splitStreamingMarkdown } from '../src/markdown-splitter.ts'

describe('hasPotentialCompletedMath', () => {
  it('returns false for plain text and currency/shell variables', () => {
    assert.equal(hasPotentialCompletedMath('Hello world'), false)
    assert.equal(hasPotentialCompletedMath('Price is $5 and $10.'), false)
    assert.equal(hasPotentialCompletedMath('US$18 or $HOME/bin:$PATH'), false)
    assert.equal(hasPotentialCompletedMath('Escaped \\$x\\$ stays literal'), false)
  })

  it('ignores inline code spans and fenced code blocks (including ```math)', () => {
    assert.equal(hasPotentialCompletedMath('Use `$a + b$` and `$c$` in code'), false)
    assert.equal(hasPotentialCompletedMath('```bash\necho $FOO $BAR\n```'), false)
    assert.equal(hasPotentialCompletedMath('```math\nE = mc^2\n```'), false)
    assert.equal(hasPotentialCompletedMath('```math\n$x + y$\n```'), false)
  })

  it('detects completed inline and display math delimiters', () => {
    assert.equal(hasPotentialCompletedMath('已知 $a^2 + b^2 = c^2$，下面继续'), true)
    assert.equal(hasPotentialCompletedMath('考虑价格 $5，以及公式 $x^2 + 1$。'), true)
    assert.equal(hasPotentialCompletedMath('求 \\(x + 1\\) 的值'), true)
    assert.equal(hasPotentialCompletedMath('$$\n\\int_0^1 x^2\\,dx\n$$'), true)
    assert.equal(hasPotentialCompletedMath('\\[\nE = mc^2\n\\]'), true)
    assert.equal(hasPotentialCompletedMath('行内 $$a + b$$ 也可以'), true)
  })

  it('returns false while a formula is still incomplete/unclosed', () => {
    assert.equal(hasPotentialCompletedMath('已知 $a^2 + b^2'), false)
    assert.equal(hasPotentialCompletedMath('已知 $$a^2 + b^2$'), false)
    assert.equal(hasPotentialCompletedMath('$$\n\\frac{a}{b}'), false)
    assert.equal(hasPotentialCompletedMath('\\[\n\\frac{a}{b}'), false)
    assert.equal(hasPotentialCompletedMath('求 \\(x + 1'), false)
    assert.equal(hasPotentialCompletedMath('Empty $$   $$ is not math'), false)
  })

  it('detects earlier completed formula even when a later formula is still streaming', () => {
    assert.equal(hasPotentialCompletedMath('公式一 $x^2$，公式二 $\\sum_{i=1}^n'), true)
    assert.equal(hasPotentialCompletedMath('第一段 \\(a+b\\)，第二段 \\[\\frac{1}{'), true)
  })

  it('allows backticks inside an already-open math formula', () => {
    assert.equal(hasPotentialCompletedMath('$$`1`$$'), true)
  })
})

describe('splitStreamingMarkdown', () => {
  it('returns empty array for empty or blank input', () => {
    assert.deepEqual(splitStreamingMarkdown(''), [])
    assert.deepEqual(splitStreamingMarkdown('   \n\n\t '), [])
  })

  it('splits paragraphs on blank lines with stable start-offset keys', () => {
    const step1 = '第一段 $x^2$。'
    const segs1 = splitStreamingMarkdown(step1)
    assert.equal(segs1.length, 1)
    assert.equal(segs1[0]?.key, 0)
    assert.equal(segs1[0]?.isTail, true)
    assert.equal(segs1[0]?.hasCompletedMath, true)

    const step2 = '第一段 $x^2$。\n\n第二段 $\\alpha'
    const segs2 = splitStreamingMarkdown(step2)
    assert.equal(segs2.length, 2)
    // Frozen prefix keeps exact same key and text
    assert.equal(segs2[0]?.key, 0)
    assert.equal(segs2[0]?.text, step1)
    assert.equal(segs2[0]?.isTail, false)
    assert.equal(segs2[0]?.hasCompletedMath, true)
    // Active tail has no completed math yet
    assert.equal(segs2[1]?.key, step1.length + 2)
    assert.equal(segs2[1]?.text, '第二段 $\\alpha')
    assert.equal(segs2[1]?.isTail, true)
    assert.equal(segs2[1]?.hasCompletedMath, false)
  })

  it('does not split inside an unclosed multi-line $$ or \\[ block containing blank lines', () => {
    const openDouble = '如下推导：\n\n$$\na = 1\n\nb = 2'
    const segs1 = splitStreamingMarkdown(openDouble)
    assert.equal(segs1.length, 2)
    assert.equal(segs1[0]?.text, '如下推导：')
    assert.equal(segs1[1]?.text, '$$\na = 1\n\nb = 2')
    assert.equal(segs1[1]?.hasCompletedMath, false)

    const closedDouble = `${openDouble}\n$$\n\n结论如下。`
    const segs2 = splitStreamingMarkdown(closedDouble)
    assert.equal(segs2.length, 3)
    assert.equal(segs2[1]?.text, '$$\na = 1\n\nb = 2\n$$')
    assert.equal(segs2[1]?.isTail, false)
    assert.equal(segs2[1]?.hasCompletedMath, true)
    assert.equal(segs2[2]?.text, '结论如下。')
    assert.equal(segs2[2]?.isTail, true)

    const openBracket = '说明：\n\n\\[\nx = 1\n\ny = 2'
    const segs3 = splitStreamingMarkdown(openBracket)
    assert.equal(segs3.length, 2)
    assert.equal(segs3[1]?.text, '\\[\nx = 1\n\ny = 2')
    assert.equal(segs3[1]?.hasCompletedMath, false)

    const closedBracket = `${openBracket}\n\\]\n\n完成。`
    const segs4 = splitStreamingMarkdown(closedBracket)
    assert.equal(segs4.length, 3)
    assert.equal(segs4[1]?.hasCompletedMath, true)
    assert.equal(segs4[2]?.text, '完成。')
  })

  it('isolates an unclosed trailing code fence so preceding math renders while fence streams', () => {
    const src = '公式 $E=mc^2$ 对应代码：\n```python\ndef energy(m, c):\n    return m * c * c'
    const segs = splitStreamingMarkdown(src)
    assert.equal(segs.length, 2)
    assert.equal(segs[0]?.text, '公式 $E=mc^2$ 对应代码：')
    assert.equal(segs[0]?.isOpenFence, false)
    assert.equal(segs[0]?.hasCompletedMath, true)
    assert.equal(segs[1]?.text, '```python\ndef energy(m, c):\n    return m * c * c')
    assert.equal(segs[1]?.isOpenFence, true)
    assert.equal(segs[1]?.isTail, true)
    assert.equal(segs[1]?.hasCompletedMath, false)
  })

  it('keeps loose lists and blockquotes intact across blank lines', () => {
    const list = '1. 第一项 $a$\n\n2. 第二项 $b$\n\n普通段落'
    const listSegs = splitStreamingMarkdown(list)
    assert.equal(listSegs.length, 2)
    assert.equal(listSegs[0]?.text, '1. 第一项 $a$\n\n2. 第二项 $b$')
    assert.equal(listSegs[0]?.hasCompletedMath, true)
    assert.equal(listSegs[1]?.text, '普通段落')

    const quote = '> 引用一 $x$\n\n> 引用二 $y$\n\n正文'
    const quoteSegs = splitStreamingMarkdown(quote)
    assert.equal(quoteSegs.length, 2)
    assert.equal(quoteSegs[0]?.text, '> 引用一 $x$\n\n> 引用二 $y$')
    assert.equal(quoteSegs[1]?.text, '正文')
  })

  it('does not treat $$ inside a fenced code block as display math', () => {
    const src = '```latex\n$$\nx = 1\n```\n\n下一段 $y = 2$'
    const segs = splitStreamingMarkdown(src)
    assert.equal(segs.length, 2)
    assert.equal(segs[0]?.text, '```latex\n$$\nx = 1\n```')
    assert.equal(segs[0]?.hasCompletedMath, false)
    assert.equal(segs[1]?.text, '下一段 $y = 2$')
    assert.equal(segs[1]?.hasCompletedMath, true)
  })

  it('handles CRLF line endings cleanly', () => {
    const src = '第一段 $a+b$\r\n\r\n第二段 $c+d$'
    const segs = splitStreamingMarkdown(src)
    assert.equal(segs.length, 2)
    assert.equal(segs[0]?.text, '第一段 $a+b$')
    assert.equal(segs[1]?.text, '第二段 $c+d$')
    assert.equal(segs[0]?.hasCompletedMath, true)
    assert.equal(segs[1]?.hasCompletedMath, true)
  })
})
