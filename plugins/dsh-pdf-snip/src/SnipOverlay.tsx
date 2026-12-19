import * as React from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  MIN_SELECTION_CSS_PX,
  normalizeRect,
  previewCropInfo,
  type Rect,
} from './crop.ts'

export interface SnipOverlayProps {
  readonly previewRoot: HTMLElement
  readonly scrollport: HTMLElement
  readonly zh: boolean
  readonly onComplete: (selection: Rect) => void
  readonly onCancel: () => void
}

interface DragState {
  readonly pointerId: number
  readonly startX: number
  readonly startY: number
  readonly currentX: number
  readonly currentY: number
}

interface LiveBadge {
  readonly pageTag: string
  readonly width: number
  readonly height: number
}

function readRect(el: HTMLElement): Rect {
  const r = el.getBoundingClientRect()
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
}

/**
 * Viewport-fixed portal overlay pinned strictly to the PDF scrollport.
 * Avoids mutating DSH's React-managed DOM, sits above PDF.js text selection
 * layers, forwards wheel scrolling when idle, and auto-dismisses on Escape,
 * right-click, or tab/panel hide.
 */
export function SnipOverlay({
  previewRoot,
  scrollport,
  zh,
  onComplete,
  onCancel,
}: SnipOverlayProps): React.ReactNode {
  const [bounds, setBounds] = useState<Rect>(() => readRect(scrollport))
  const [drag, setDrag] = useState<DragState | null>(null)
  const [badge, setBadge] = useState<LiveBadge | null>(null)
  const overlayRef = useRef<HTMLDivElement | null>(null)

  // Track scrollport geometry across resizes and layout shifts.
  useLayoutEffect(() => {
    let rafId = 0
    const sync = (): void => {
      cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        const next = readRect(scrollport)
        setBounds(prev => (
          prev.left === next.left && prev.top === next.top
          && prev.right === next.right && prev.bottom === next.bottom
            ? prev
            : next
        ))
      })
    }

    sync()
    const ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(sync)
    ro?.observe(scrollport)
    window.addEventListener('resize', sync)
    window.addEventListener('scroll', sync, true)
    return () => {
      cancelAnimationFrame(rafId)
      ro?.disconnect()
      window.removeEventListener('resize', sync)
      window.removeEventListener('scroll', sync, true)
    }
  }, [scrollport])

  // Auto-cancel if the tab is switched (`display: none`) or sidebar collapses.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => {
      if (entries.every(entry => !entry.isIntersecting)) {
        onCancel()
      }
    }, { threshold: 0 })
    io.observe(previewRoot)
    return () => { io.disconnect() }
  }, [previewRoot, onCancel])

  // Capture Escape before DSH's navigator/modal handlers so only snip mode exits.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => { window.removeEventListener('keydown', onKeyDown, true) }
  }, [onCancel])

  // Forward non-zoom wheel events to the underlying scrollport while idle.
  useEffect(() => {
    const node = overlayRef.current
    if (node === null) return
    const onWheel = (event: WheelEvent): void => {
      if (drag !== null) return
      if (event.ctrlKey) return
      event.preventDefault()
      scrollport.scrollBy({ left: event.deltaX, top: event.deltaY })
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => { node.removeEventListener('wheel', onWheel) }
  }, [drag, scrollport])

  const width = Math.max(0, bounds.right - bounds.left)
  const height = Math.max(0, bounds.bottom - bounds.top)
  if (width < 4 || height < 4) return null

  const selection = drag === null
    ? null
    : normalizeRect(drag.startX, drag.startY, drag.currentX, drag.currentY, bounds)

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag({
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      currentX: event.clientX,
      currentY: event.clientY,
    })
    setBadge(null)
  }

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (drag === null || event.pointerId !== drag.pointerId) return
    event.preventDefault()
    const nextDrag: DragState = {
      ...drag,
      currentX: event.clientX,
      currentY: event.clientY,
    }
    setDrag(nextDrag)
    const rect = normalizeRect(nextDrag.startX, nextDrag.startY, nextDrag.currentX, nextDrag.currentY, bounds)
    if (rect.right - rect.left >= MIN_SELECTION_CSS_PX && rect.bottom - rect.top >= MIN_SELECTION_CSS_PX) {
      setBadge(previewCropInfo(previewRoot, rect))
    } else {
      setBadge(null)
    }
  }

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (drag === null || event.pointerId !== drag.pointerId) return
    event.preventDefault()
    event.stopPropagation()
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // Ignore if pointer capture already ended.
    }
    const rect = normalizeRect(drag.startX, drag.startY, event.clientX, event.clientY, bounds)
    setDrag(null)
    setBadge(null)
    if (rect.right - rect.left < MIN_SELECTION_CSS_PX || rect.bottom - rect.top < MIN_SELECTION_CSS_PX) {
      return
    }
    onComplete(rect)
  }

  const handlePointerCancel = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (drag === null || event.pointerId !== drag.pointerId) return
    setDrag(null)
    setBadge(null)
  }

  const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    onCancel()
  }

  const selLeft = selection === null ? 0 : selection.left - bounds.left
  const selTop = selection === null ? 0 : selection.top - bounds.top
  const selWidth = selection === null ? 0 : selection.right - selection.left
  const selHeight = selection === null ? 0 : selection.bottom - selection.top

  const badgeTop = selTop + selHeight + 28 < height
    ? selTop + selHeight + 6
    : Math.max(6, selTop - 24)
  const badgeLeft = Math.min(Math.max(6, selLeft), Math.max(6, width - 130))

  return createPortal(
    <div
      ref={overlayRef}
      className="dsh-ps-overlay"
      data-dsh-pdf-snip-overlay
      role="application"
      aria-label={zh ? '框选 PDF 区域' : 'Select PDF region'}
      style={{
        left: `${bounds.left}px`,
        top: `${bounds.top}px`,
        width: `${width}px`,
        height: `${height}px`,
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onContextMenu={handleContextMenu}
    >
      {selection === null && <div className="dsh-ps-scrim" />}
      {selection === null && (
        <div className="dsh-ps-hint">
          <span>{zh ? '拖拽框选区域以作为图片引用' : 'Drag to snip region as image reference'}</span>
          <kbd>Esc</kbd>
        </div>
      )}
      {selection !== null && (
        <div
          className="dsh-ps-selection"
          style={{
            left: `${selLeft}px`,
            top: `${selTop}px`,
            width: `${selWidth}px`,
            height: `${selHeight}px`,
          }}
        />
      )}
      {selection !== null && badge !== null && (
        <div
          className="dsh-ps-badge"
          style={{
            left: `${badgeLeft}px`,
            top: `${badgeTop}px`,
          }}
        >
          {badge.pageTag} · {badge.width}×{badge.height}
        </div>
      )}
    </div>,
    document.body,
  )
}
