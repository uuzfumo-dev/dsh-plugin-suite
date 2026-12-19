/**
 * Pure geometry planning + DOM canvas cropping for PDF / Office-to-PDF sidebar
 * previews (`[data-pdf-preview]` -> `[data-pdf-page]` -> `canvas`).
 */

export const SNIPPABLE_EXTENSIONS: ReadonlySet<string> = new Set([
  'pdf',
  'doc',
  'docx',
  'ppt',
  'pptx',
])

export const DEFAULT_MAX_IMAGE_DIMENSION = 4096
export const DEFAULT_PAGE_GAP_PX = 8
export const MIN_SELECTION_CSS_PX = 8

export interface Rect {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

export interface PageCanvasEntry {
  readonly page: number
  readonly rect: Rect
  readonly pixelWidth: number
  readonly pixelHeight: number
}

export interface CropSlice {
  readonly page: number
  readonly sx: number
  readonly sy: number
  readonly sw: number
  readonly sh: number
  readonly dx: number
  readonly dy: number
  readonly dw: number
  readonly dh: number
}

export interface CropPlan {
  readonly pages: readonly number[]
  readonly width: number
  readonly height: number
  readonly slices: readonly CropSlice[]
}

export interface SnipCapture {
  readonly file: File
  readonly blob: Blob
  readonly pages: readonly number[]
  readonly pageTag: string
  readonly width: number
  readonly height: number
}

export function isSnippablePath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/')
  const name = normalized.slice(normalized.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return false
  return SNIPPABLE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase())
}

export function baseNameOf(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

/**
 * Format 1-based page numbers into a compact human/model tag such as `p.12` or `p.12-13`.
 */
export function formatPageRange(pages: readonly number[]): string {
  const unique = [...new Set(pages.filter(p => Number.isInteger(p) && p > 0))].sort((a, b) => a - b)
  if (unique.length === 0) return 'p.?'
  if (unique.length === 1) return `p.${unique[0]}`
  let contiguous = true
  for (let i = 1; i < unique.length; i++) {
    if (unique[i] !== unique[i - 1] + 1) {
      contiguous = false
      break
    }
  }
  return contiguous ? `p.${unique[0]}-${unique[unique.length - 1]}` : `p.${unique.join(',')}`
}

/**
 * Build a descriptive PNG filename for a cropped PDF region, e.g. `thesis-p12.png`.
 */
export function buildSnipFilename(sourcePath: string, pages: readonly number[]): string {
  const name = baseNameOf(sourcePath)
  const dot = name.lastIndexOf('.')
  const rawStem = dot > 0 ? name.slice(0, dot) : name
  const stem = rawStem
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'pdf-snip'
  const pageSuffix = formatPageRange(pages).replace(/\./g, '').replace(/,/g, '_')
  return `${stem}-${pageSuffix}.png`
}

export function normalizeRect(x1: number, y1: number, x2: number, y2: number, bounds?: Rect): Rect {
  let left = Math.min(x1, x2)
  let right = Math.max(x1, x2)
  let top = Math.min(y1, y2)
  let bottom = Math.max(y1, y2)
  if (bounds !== undefined) {
    left = Math.max(bounds.left, Math.min(left, bounds.right))
    right = Math.max(bounds.left, Math.min(right, bounds.right))
    top = Math.max(bounds.top, Math.min(top, bounds.bottom))
    bottom = Math.max(bounds.top, Math.min(bottom, bounds.bottom))
  }
  return { left, top, right, bottom }
}

/**
 * Compute pixel-accurate crop slices across one or more rendered PDF pages.
 * Returns `null` when the selection does not intersect any rendered page canvas.
 */
export function computeCropPlan(
  selection: Rect,
  pages: readonly PageCanvasEntry[],
  options?: { readonly maxDimension?: number; readonly pageGapPx?: number },
): CropPlan | null {
  const maxDimension = options?.maxDimension ?? DEFAULT_MAX_IMAGE_DIMENSION
  const pageGapPx = options?.pageGapPx ?? DEFAULT_PAGE_GAP_PX

  interface RawSlice {
    readonly page: number
    readonly ix1: number
    readonly sx: number
    readonly sy: number
    readonly sw: number
    readonly sh: number
    readonly scaleX: number
    readonly scaleY: number
  }

  const hits: RawSlice[] = []
  for (const entry of pages) {
    if (entry.pixelWidth <= 0 || entry.pixelHeight <= 0) continue
    const cssW = entry.rect.right - entry.rect.left
    const cssH = entry.rect.bottom - entry.rect.top
    if (cssW <= 0 || cssH <= 0) continue

    const ix1 = Math.max(selection.left, entry.rect.left)
    const iy1 = Math.max(selection.top, entry.rect.top)
    const ix2 = Math.min(selection.right, entry.rect.right)
    const iy2 = Math.min(selection.bottom, entry.rect.bottom)
    if (ix2 - ix1 < 1 || iy2 - iy1 < 1) continue

    const scaleX = entry.pixelWidth / cssW
    const scaleY = entry.pixelHeight / cssH
    const sx = Math.max(0, Math.min(entry.pixelWidth - 1, Math.floor((ix1 - entry.rect.left) * scaleX)))
    const sy = Math.max(0, Math.min(entry.pixelHeight - 1, Math.floor((iy1 - entry.rect.top) * scaleY)))
    const sx2 = Math.max(sx + 1, Math.min(entry.pixelWidth, Math.ceil((ix2 - entry.rect.left) * scaleX)))
    const sy2 = Math.max(sy + 1, Math.min(entry.pixelHeight, Math.ceil((iy2 - entry.rect.top) * scaleY)))

    hits.push({
      page: entry.page,
      ix1,
      sx,
      sy,
      sw: sx2 - sx,
      sh: sy2 - sy,
      scaleX,
      scaleY,
    })
  }

  if (hits.length === 0) return null
  hits.sort((a, b) => a.page - b.page)

  const minIx1 = Math.min(...hits.map(h => h.ix1))
  const avgScaleY = hits.reduce((sum, h) => sum + h.scaleY, 0) / hits.length
  const gap = hits.length > 1 ? Math.max(2, Math.round(pageGapPx * avgScaleY)) : 0

  let cursorY = 0
  let totalWidth = 0
  const unscaled: CropSlice[] = []
  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i]
    const dx = Math.max(0, Math.round((hit.ix1 - minIx1) * hit.scaleX))
    const dy = cursorY
    unscaled.push({
      page: hit.page,
      sx: hit.sx,
      sy: hit.sy,
      sw: hit.sw,
      sh: hit.sh,
      dx,
      dy,
      dw: hit.sw,
      dh: hit.sh,
    })
    totalWidth = Math.max(totalWidth, dx + hit.sw)
    cursorY += hit.sh + (i < hits.length - 1 ? gap : 0)
  }

  const totalHeight = cursorY
  if (totalWidth <= 0 || totalHeight <= 0) return null

  const peak = Math.max(totalWidth, totalHeight)
  const ratio = peak > maxDimension ? maxDimension / peak : 1
  if (ratio === 1) {
    return {
      pages: hits.map(h => h.page),
      width: totalWidth,
      height: totalHeight,
      slices: unscaled,
    }
  }

  return {
    pages: hits.map(h => h.page),
    width: Math.max(1, Math.round(totalWidth * ratio)),
    height: Math.max(1, Math.round(totalHeight * ratio)),
    slices: unscaled.map(slice => ({
      ...slice,
      dx: Math.round(slice.dx * ratio),
      dy: Math.round(slice.dy * ratio),
      dw: Math.max(1, Math.round(slice.dw * ratio)),
      dh: Math.max(1, Math.round(slice.dh * ratio)),
    })),
  }
}

export interface LivePageCanvas {
  readonly entry: PageCanvasEntry
  readonly canvas: HTMLCanvasElement
}

/** Collect all currently rendered, visible PDF page canvases inside a preview root. */
export function collectRenderedPdfPages(previewRoot: HTMLElement): readonly LivePageCanvas[] {
  const pdfRoot = previewRoot.querySelector<HTMLElement>('[data-pdf-preview]')
  if (pdfRoot === null) return []
  const result: LivePageCanvas[] = []
  const pageEls = pdfRoot.querySelectorAll<HTMLElement>('[data-pdf-page]')
  for (const pageEl of pageEls) {
    const page = Number(pageEl.getAttribute('data-pdf-page'))
    if (!Number.isInteger(page) || page <= 0) continue
    const canvas = pageEl.querySelector<HTMLCanvasElement>('canvas')
    if (canvas === null || canvas.width <= 0 || canvas.height <= 0) continue
    if (canvas.closest('[hidden]') !== null) continue
    const rect = canvas.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    result.push({
      entry: {
        page,
        rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
        pixelWidth: canvas.width,
        pixelHeight: canvas.height,
      },
      canvas,
    })
  }
  return result
}

/** Inspect which pages & output pixel size a live drag rect would capture. */
export function previewCropInfo(
  previewRoot: HTMLElement,
  selection: Rect,
): { readonly pageTag: string; readonly width: number; readonly height: number } | null {
  const livePages = collectRenderedPdfPages(previewRoot)
  const plan = computeCropPlan(selection, livePages.map(p => p.entry))
  if (plan === null) return null
  return {
    pageTag: formatPageRange(plan.pages),
    width: plan.width,
    height: plan.height,
  }
}

/**
 * Crop the selected viewport rectangle out of the rendered PDF canvases and
 * encode the result as a PNG `File`.
 */
export async function capturePdfSelection(
  previewRoot: HTMLElement,
  selection: Rect,
  sourcePath: string,
): Promise<SnipCapture | null> {
  const livePages = collectRenderedPdfPages(previewRoot)
  const plan = computeCropPlan(selection, livePages.map(p => p.entry))
  if (plan === null) return null

  const byPage = new Map<number, HTMLCanvasElement>()
  for (const item of livePages) byPage.set(item.entry.page, item.canvas)

  const output = document.createElement('canvas')
  output.width = plan.width
  output.height = plan.height
  const ctx2d = output.getContext('2d')
  if (ctx2d === null) throw new Error('Unable to acquire 2D canvas context')

  // Fill with white so transparent PDF areas never render black in dark themes.
  ctx2d.fillStyle = '#ffffff'
  ctx2d.fillRect(0, 0, plan.width, plan.height)
  ctx2d.imageSmoothingEnabled = true
  ctx2d.imageSmoothingQuality = 'high'

  for (let i = 0; i < plan.slices.length; i++) {
    const slice = plan.slices[i]
    const sourceCanvas = byPage.get(slice.page)
    if (sourceCanvas === undefined) continue
    ctx2d.drawImage(
      sourceCanvas,
      slice.sx,
      slice.sy,
      slice.sw,
      slice.sh,
      slice.dx,
      slice.dy,
      slice.dw,
      slice.dh,
    )
    // Draw a subtle separator line in the gap between stitched pages.
    if (i < plan.slices.length - 1) {
      const next = plan.slices[i + 1]
      const gapStart = slice.dy + slice.dh
      const gapHeight = next.dy - gapStart
      if (gapHeight >= 2) {
        ctx2d.fillStyle = '#e5e7eb'
        ctx2d.fillRect(0, gapStart + Math.floor(gapHeight / 2), plan.width, 1)
      }
    }
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    output.toBlob((result) => {
      if (result !== null) resolve(result)
      else reject(new Error('Failed to encode PNG blob from PDF canvas'))
    }, 'image/png')
  })

  // Release backing buffer promptly.
  output.width = 0
  output.height = 0

  const pageTag = formatPageRange(plan.pages)
  const filename = buildSnipFilename(sourcePath, plan.pages)
  const file = new File([blob], filename, { type: 'image/png', lastModified: Date.now() })
  return {
    file,
    blob,
    pages: plan.pages,
    pageTag,
    width: plan.width,
    height: plan.height,
  }
}
