import * as React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { deliverSnipToComposer } from './composer.ts'
import { capturePdfSelection, isSnippablePath, type Rect } from './crop.ts'
import { SnipOverlay } from './SnipOverlay.tsx'
import type { DocumentActionSlotProps, DshClientContext } from './types.ts'

interface ToastState {
  readonly id: number
  readonly text: string
  readonly tone: 'info' | 'warn' | 'error'
}

function isZhLocale(ctx: DshClientContext): boolean {
  try {
    const lang = ctx.get('locale')?.current?.getSnapshot?.()
      ?? (typeof document !== 'undefined' ? document.documentElement.lang : '')
      ?? (typeof navigator !== 'undefined' ? navigator.language : '')
    return lang.toLowerCase().startsWith('zh')
  } catch {
    return true
  }
}

function findPreviewRoot(button: HTMLButtonElement | null): HTMLElement | null {
  if (button === null) return null
  return button.closest<HTMLElement>('[data-textpreview-state]')
    ?? button.closest<HTMLElement>('[data-document-preview]')
}

function findScrollport(previewRoot: HTMLElement | null): HTMLElement | null {
  if (previewRoot === null) return null
  return previewRoot.querySelector<HTMLElement>('[data-document-zoom-scrollport]')
    ?? previewRoot.querySelector<HTMLElement>('[data-textpreview-body]')
}

function hasRenderedPdfCanvas(previewRoot: HTMLElement | null): boolean {
  if (previewRoot === null) return false
  const pdfRoot = previewRoot.querySelector<HTMLElement>('[data-pdf-preview]')
  if (pdfRoot === null) return false
  const canvases = pdfRoot.querySelectorAll<HTMLCanvasElement>('[data-pdf-page] canvas')
  for (const canvas of canvases) {
    if (canvas.width > 0 && canvas.height > 0 && canvas.closest('[hidden]') === null) {
      return true
    }
  }
  return false
}

function SnipIcon(): React.ReactNode {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 5.25V3.5C2.5 2.95 2.95 2.5 3.5 2.5H5.25M10.75 2.5H12.5C13.05 2.5 13.5 2.95 13.5 3.5V5.25M13.5 10.75V12.5C13.5 13.05 13.05 13.5 12.5 13.5H10.75M5.25 13.5H3.5C2.95 13.5 2.5 13.05 2.5 12.5V10.75"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect
        x="5.25"
        y="5.25"
        width="5.5"
        height="5.5"
        rx="1"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeDasharray="2 1.5"
      />
    </svg>
  )
}

/**
 * Header action rendered inside `sidebar.right.tab.document.actions`.
 * Appears for PDF and Office-to-PDF documents (`.pdf`, `.doc`, `.docx`, `.ppt`, `.pptx`).
 */
export function PdfSnipAction({ sessionId, absolutePath, ctx }: DocumentActionSlotProps): React.ReactNode {
  const snippable = isSnippablePath(absolutePath)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const [pdfReady, setPdfReady] = useState(false)
  const [snipping, setSnipping] = useState(false)
  const [busy, setBusy] = useState(false)
  const [targets, setTargets] = useState<{
    readonly previewRoot: HTMLElement
    readonly scrollport: HTMLElement
  } | null>(null)
  const [toast, setToast] = useState<ToastState | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const toastSeqRef = useRef(0)

  const zh = isZhLocale(ctx)

  const showToast = useCallback((text: string, tone: ToastState['tone'] = 'info', durationMs = 2600): void => {
    clearTimeout(toastTimerRef.current)
    const id = ++toastSeqRef.current
    setToast({ id, text, tone })
    toastTimerRef.current = setTimeout(() => {
      setToast(current => (current?.id === id ? null : current))
    }, durationMs)
  }, [])

  useEffect(() => () => { clearTimeout(toastTimerRef.current) }, [])

  // Exit snip mode whenever the tab switches to a different file.
  useEffect(() => {
    setSnipping(false)
    setTargets(null)
  }, [absolutePath])

  // Watch enclosing preview container so Office/PDF transitions enable the button automatically.
  useEffect(() => {
    if (!snippable) {
      setPdfReady(false)
      return
    }
    const previewRoot = findPreviewRoot(buttonRef.current)
    if (previewRoot === null) {
      setPdfReady(false)
      return
    }
    const sync = (): void => {
      setPdfReady(hasRenderedPdfCanvas(previewRoot))
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(previewRoot, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'width', 'data-document-preview', 'data-textpreview-state'],
    })
    return () => { observer.disconnect() }
  }, [snippable, absolutePath])

  const handleToggle = useCallback((): void => {
    if (busy) return
    if (snipping) {
      setSnipping(false)
      setTargets(null)
      return
    }
    const previewRoot = findPreviewRoot(buttonRef.current)
    const scrollport = findScrollport(previewRoot)
    if (previewRoot === null || scrollport === null || !hasRenderedPdfCanvas(previewRoot)) {
      showToast(zh ? 'PDF 页面尚未渲染完成，请稍后再试' : 'PDF page is still rendering', 'warn')
      return
    }
    setTargets({ previewRoot, scrollport })
    setSnipping(true)
  }, [busy, snipping, showToast, zh])

  const handleCancel = useCallback((): void => {
    setSnipping(false)
    setTargets(null)
  }, [])

  const handleComplete = useCallback((selection: Rect): void => {
    const active = targets
    setSnipping(false)
    setTargets(null)
    if (active === null) return

    setBusy(true)
    void (async () => {
      try {
        const capture = await capturePdfSelection(active.previewRoot, selection, absolutePath)
        if (capture === null) {
          showToast(zh ? '框选区域未包含 PDF 页面内容' : 'Selection does not overlap any PDF page', 'warn')
          return
        }
        const delivered = await deliverSnipToComposer(
          ctx,
          sessionId,
          absolutePath,
          capture.file,
          capture.blob,
          capture.pageTag,
        )
        if (delivered.mode === 'attached') {
          const msg = delivered.chipInserted
            ? (zh
                ? `已引用 ${delivered.label}（${capture.width}×${capture.height}）`
                : `Attached ${delivered.label} (${capture.width}×${capture.height})`)
            : (zh
                ? `已添加截图附件 ${delivered.label}`
                : `Attached image ${delivered.label}`)
          showToast(msg, 'info', 2400)
        } else if (delivered.mode === 'clipboard') {
          showToast(
            zh
              ? `输入框暂不可用，已复制 ${delivered.label} 到剪贴板，可按 Ctrl+V 粘贴`
              : `Composer unavailable — copied ${delivered.label} to clipboard (Ctrl+V to paste)`,
            'warn',
            3600,
          )
        } else {
          showToast(
            zh
              ? `无法添加到输入框或剪贴板（${delivered.reason ?? '未知错误'}）`
              : `Failed to attach or copy image (${delivered.reason ?? 'unknown error'})`,
            'error',
            3600,
          )
        }
      } catch (error) {
        console.error('[dsh-pdf-snip] capture failed:', error)
        showToast(
          zh
            ? `截图失败：${error instanceof Error ? error.message : String(error)}`
            : `Capture failed: ${error instanceof Error ? error.message : String(error)}`,
          'error',
          3600,
        )
      } finally {
        setBusy(false)
      }
    })()
  }, [targets, absolutePath, ctx, sessionId, showToast, zh])

  if (!snippable) return null

  const title = snipping
    ? (zh ? '取消框选（Esc）' : 'Cancel snip (Esc)')
    : pdfReady
      ? (zh ? '框选区域作为图片引用' : 'Snip region as image reference')
      : (zh ? '等待 PDF 渲染完成…' : 'Waiting for PDF to render…')

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="dsh-ps-btn"
        data-dsh-pdf-snip-btn
        data-active={snipping ? 'true' : undefined}
        aria-label={title}
        aria-pressed={snipping}
        title={title}
        disabled={busy || (!snipping && !pdfReady)}
        onClick={handleToggle}
      >
        <SnipIcon />
      </button>
      {snipping && targets !== null && (
        <SnipOverlay
          previewRoot={targets.previewRoot}
          scrollport={targets.scrollport}
          zh={zh}
          onComplete={handleComplete}
          onCancel={handleCancel}
        />
      )}
      {toast !== null && typeof document !== 'undefined' && createPortal(
        <div className="dsh-ps-toast" data-tone={toast.tone} role="status" aria-live="polite">
          <span className="dsh-ps-toast-dot" aria-hidden="true" />
          <span>{toast.text}</span>
        </div>,
        document.body,
      )}
    </>
  )
}
