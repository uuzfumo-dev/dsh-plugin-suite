import * as React from 'react'
import type { GmailLocaleKey } from '../../shared/locale.ts'
import { sanitizeHtmlForSandbox } from '../../host/sanitize.ts'

export interface HtmlMailFrameProps {
  readonly htmlBody: string
  readonly plainText: string
  readonly t: (key: GmailLocaleKey) => string
}

export function HtmlMailFrame({ htmlBody, plainText, t }: HtmlMailFrameProps) {
  const hasHtml = htmlBody.trim().length > 0
  const [viewMode, setViewMode] = React.useState<'html' | 'plain'>(hasHtml ? 'html' : 'plain')
  const [allowImages, setAllowImages] = React.useState(false)

  const hasRemoteImages = React.useMemo(
    () => /<img\b[^>]*src\s*=\s*["']https?:\/\//i.test(htmlBody) || /url\(\s*['"]?https?:\/\//i.test(htmlBody),
    [htmlBody],
  )

  const srcDoc = React.useMemo(
    () => (hasHtml && viewMode === 'html' ? sanitizeHtmlForSandbox(htmlBody, allowImages) : ''),
    [hasHtml, viewMode, htmlBody, allowImages],
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {hasHtml && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
          <button
            type="button"
            className="dsh-gmail-btn sm"
            onClick={() => setViewMode(m => (m === 'html' ? 'plain' : 'html'))}
          >
            {viewMode === 'html' ? t('action.plainView') : t('action.htmlView')}
          </button>
          {viewMode === 'html' && hasRemoteImages && (
            <button
              type="button"
              className="dsh-gmail-btn sm"
              onClick={() => setAllowImages(v => !v)}
            >
              {allowImages ? t('action.hideImages') : t('action.loadImages')}
            </button>
          )}
        </div>
      )}

      {hasHtml && viewMode === 'html' ? (
        <iframe
          className="dsh-gmail-iframe"
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={srcDoc}
          title="Email HTML preview"
          style={{ height: 340 }}
        />
      ) : (
        <pre className="dsh-gmail-plain">{plainText || '(空正文 / Empty body)'}</pre>
      )}
    </div>
  )
}
