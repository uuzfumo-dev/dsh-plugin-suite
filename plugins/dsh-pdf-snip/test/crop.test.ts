import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSnipFilename,
  computeCropPlan,
  formatPageRange,
  isSnippablePath,
  normalizeRect,
  type PageCanvasEntry,
} from '../src/crop.ts'

test('isSnippablePath matches PDF and Office document extensions only', () => {
  assert.equal(isSnippablePath('/a/b/paper.pdf'), true)
  assert.equal(isSnippablePath('/a/b/PAPER.PDF'), true)
  assert.equal(isSnippablePath('/a/b/report.docx'), true)
  assert.equal(isSnippablePath('/a/b/slides.pptx'), true)
  assert.equal(isSnippablePath('C:\\docs\\deck.ppt'), true)
  assert.equal(isSnippablePath('/a/b/legacy.doc'), true)
  assert.equal(isSnippablePath('/a/b/sheet.xlsx'), false)
  assert.equal(isSnippablePath('/a/b/readme.md'), false)
  assert.equal(isSnippablePath('/a/b/.pdf'), false)
  assert.equal(isSnippablePath('/a/b/noext'), false)
})

test('formatPageRange handles single, contiguous, and non-contiguous pages', () => {
  assert.equal(formatPageRange([12]), 'p.12')
  assert.equal(formatPageRange([13, 12]), 'p.12-13')
  assert.equal(formatPageRange([4, 2, 3, 2]), 'p.2-4')
  assert.equal(formatPageRange([1, 4]), 'p.1,4')
  assert.equal(formatPageRange([]), 'p.?')
})

test('buildSnipFilename sanitizes names and preserves CJK characters', () => {
  assert.equal(buildSnipFilename('/ws/docs/高等数学 讲义.pdf', [12]), '高等数学-讲义-p12.png')
  assert.equal(buildSnipFilename('/ws/report (final).docx', [3, 4]), 'report-final-p3-4.png')
})

test('normalizeRect clamps to bounds regardless of drag direction', () => {
  const r = normalizeRect(300, 250, 50, 40, { left: 100, top: 80, right: 260, bottom: 200 })
  assert.deepEqual(r, { left: 100, top: 80, right: 260, bottom: 200 })
})

test('computeCropPlan maps CSS coordinates to high-DPI backing pixels for single page', () => {
  const pages: PageCanvasEntry[] = [
    {
      page: 5,
      rect: { left: 100, top: 100, right: 500, bottom: 600 },
      pixelWidth: 800,
      pixelHeight: 1000,
    },
  ]
  const plan = computeCropPlan({ left: 150, top: 200, right: 350, bottom: 450 }, pages)
  assert.ok(plan)
  assert.deepEqual(plan.pages, [5])
  assert.equal(plan.width, 400)
  assert.equal(plan.height, 500)
  assert.deepEqual(plan.slices, [
    { page: 5, sx: 100, sy: 200, sw: 400, sh: 500, dx: 0, dy: 0, dw: 400, dh: 500 },
  ])
})

test('computeCropPlan stitches multi-page selections vertically in page order', () => {
  const pages: PageCanvasEntry[] = [
    {
      page: 13,
      rect: { left: 100, top: 420, right: 500, bottom: 820 },
      pixelWidth: 800,
      pixelHeight: 800,
    },
    {
      page: 12,
      rect: { left: 100, top: 0, right: 500, bottom: 400 },
      pixelWidth: 800,
      pixelHeight: 800,
    },
  ]
  const plan = computeCropPlan({ left: 200, top: 350, right: 400, bottom: 470 }, pages, { pageGapPx: 6 })
  assert.ok(plan)
  assert.deepEqual(plan.pages, [12, 13])
  assert.equal(plan.width, 400)
  // 50 CSS px * 2 = 100px from p.12 + 12px gap (6 * 2) + 50 CSS px * 2 = 100px from p.13
  assert.equal(plan.height, 212)
  assert.equal(plan.slices[0].page, 12)
  assert.equal(plan.slices[0].dy, 0)
  assert.equal(plan.slices[1].page, 13)
  assert.equal(plan.slices[1].dy, 112)
})

test('computeCropPlan caps output dimensions to maxDimension while preserving aspect ratio', () => {
  const pages: PageCanvasEntry[] = [
    {
      page: 1,
      rect: { left: 0, top: 0, right: 1000, bottom: 2000 },
      pixelWidth: 4000,
      pixelHeight: 8000,
    },
  ]
  const plan = computeCropPlan({ left: 0, top: 0, right: 1000, bottom: 2000 }, pages, { maxDimension: 2000 })
  assert.ok(plan)
  assert.equal(plan.width, 1000)
  assert.equal(plan.height, 2000)
  assert.equal(plan.slices[0].dw, 1000)
  assert.equal(plan.slices[0].dh, 2000)
})

test('computeCropPlan returns null when selection misses all pages', () => {
  const pages: PageCanvasEntry[] = [
    {
      page: 1,
      rect: { left: 100, top: 100, right: 300, bottom: 400 },
      pixelWidth: 400,
      pixelHeight: 600,
    },
  ]
  assert.equal(computeCropPlan({ left: 0, top: 0, right: 50, bottom: 50 }, pages), null)
})
