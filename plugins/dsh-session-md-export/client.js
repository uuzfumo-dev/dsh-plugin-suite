window.__ModuleLoader__.load({
  id: 'dsh-session-md-export',
  /**
   * Browser half: one compact Session-header button that downloads the Markdown
   * the Host half renders. It owns no export logic — only the gesture, the
   * in-flight state and the failure text.
   */
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Must mirror `EXPORT_ROUTE` in `render.js`; the halves cannot import each other. */
    const ROUTE = 'api/session.markdown-dialogue'
    const NS = 'session-md-export'

    const zh = {
      'action.export': '下载对话为 Markdown',
      'action.working': '正在导出…',
      'action.done': '已交给浏览器下载',
      'error.failed': '导出失败，可以重试。',
      'error.auth': '导出失败。请重新登录后重试。',
      'error.denied': '导出失败。当前连接没有导出权限。',
      'error.missing': '导出失败。找不到该会话。',
    }
    const en = {
      'action.export': 'Download dialogue as Markdown',
      'action.working': 'Exporting…',
      'action.done': 'Sent to browser for download',
      'error.failed': 'Export failed. Try again.',
      'error.auth': 'Export failed. Sign in again and retry.',
      'error.denied': 'Export failed. This connection cannot export sessions.',
      'error.missing': 'Export failed. The session was not found.',
    }

    const BUTTON_STYLES = `
      .dsh-session-md-export-button {
        display: inline-flex; align-items: center; justify-content: center;
        width: 28px; height: 28px; padding: 0; flex: none; border: none;
        border-radius: var(--dsw-radius-sm); background: transparent;
        color: var(--dsw-alias-label-secondary); cursor: pointer;
      }
      .dsh-session-md-export-button:enabled:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .dsh-session-md-export-button:enabled:active { background: var(--dsw-alias-interactive-bg-active); }
      .dsh-session-md-export-button:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
      .dsh-session-md-export-button:disabled { cursor: progress; opacity: .65; }
      .dsh-session-md-export-button[data-phase="error"] { color: var(--dsw-alias-state-error-primary); }
      .dsh-session-md-export-status {
        position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden;
        clip-path: inset(50%); white-space: nowrap;
      }
      @media (prefers-reduced-motion: no-preference) {
        .dsh-session-md-export-button[data-phase="working"] svg { animation: dsh-session-md-export-spin .8s linear infinite; }
      }
      @keyframes dsh-session-md-export-spin { to { transform: rotate(360deg); } }
    `

    /**
     * Minimal per-Session phase store; `useSyncExternalStore` needs a stable
     * snapshot reference, which replacement-on-write provides.
     * @returns {{ get: Function, subscribe: Function, set: Function }}
     */
    function createStore() {
      const entries = new Map()
      const listeners = new Set()
      return {
        get(sessionId) {
          return entries.get(String(sessionId))
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        set(sessionId, entry) {
          if (entry === undefined) entries.delete(String(sessionId))
          else entries.set(String(sessionId), entry)
          for (const listener of listeners) listener()
        },
      }
    }

    /**
     * Read the preferred filename out of a `content-disposition` header.
     * @param {string | null} disposition - the raw header value.
     * @returns {string | undefined} the decoded filename.
     */
    function filenameFrom(disposition) {
      if (typeof disposition !== 'string') return undefined
      const utf8 = /filename\*=UTF-8''([^;]+)/iu.exec(disposition)
      if (utf8 !== null) {
        try {
          return decodeURIComponent(utf8[1])
        } catch {
          // Fall through to the ASCII name below.
        }
      }
      const plain = /filename="([^"]*)"/iu.exec(disposition)
      return plain?.[1]
    }

    /**
     * Hand a finished blob to the browser download manager.
     * @param {Blob} blob - the rendered document.
     * @param {string} filename - preferred local filename.
     */
    function saveBlob(blob, filename) {
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      anchor.rel = 'noopener'
      try {
        anchor.click()
      } finally {
        // The download manager keeps its own reference; release ours shortly after.
        window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
      }
    }

    function exportErrorKey(status) {
      if (status === 401) return 'error.auth'
      if (status === 403) return 'error.denied'
      if (status === 404) return 'error.missing'
      return 'error.failed'
    }

    const ICONS = {
      download: [
        ['path', { d: 'M8 2.6v6.4' }],
        ['path', { d: 'M5.4 6.7 8 9.3l2.6-2.6' }],
        ['path', { d: 'M3 11.4v1.2a.9.9 0 0 0 .9.9h8.2a.9.9 0 0 0 .9-.9v-1.2' }],
      ],
      working: [['path', { d: 'M8 3.4A4.6 4.6 0 1 1 3.4 8' }]],
      done: [['path', { d: 'M3.6 8.4 6.5 11.3 12.4 4.7' }]],
      error: [
        ['path', { d: 'M8 3.4v5.1' }],
        ['circle', { cx: 8, cy: 11.5, r: 0.85, fill: 'currentColor', stroke: 'none' }],
      ],
    }

    /**
     * @param {keyof ICONS} name - glyph to draw.
     * @returns {object} the icon element.
     */
    function icon(name) {
      return h(
        'svg',
        {
          viewBox: '0 0 16 16',
          width: 15,
          height: 15,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block' },
        },
        ICONS[name].map(([tag, attributes], index) => h(tag, { key: index, ...attributes })),
      )
    }

    /**
     * One right-aligned header control; never opens a panel or takes focus away.
     * @param {object} props - standard slot props plus this plugin's injections.
     * @returns {object | null} the control, or nothing without a Session.
     */
    function ExportButton(props) {
      const sessionId = props.sessionId
      const t = typeof props.t === 'function' ? props.t : (key) => key
      const store = props.statusStore
      const request = props.requestExport
      const entry = React.useSyncExternalStore(
        store.subscribe,
        () => store.get(sessionId),
        () => undefined,
      )
      const phase = entry?.phase ?? 'idle'

      if (sessionId === undefined || sessionId === null) return null

      const busy = phase === 'working'
      const failed = phase === 'error'
      const action = t('action.export')
      const status = busy ? t('action.working') : phase === 'done' ? t('action.done') : failed ? t(entry.errorKey) : ''

      return h(
        React.Fragment,
        null,
        h('style', null, BUTTON_STYLES),
        h('span', { className: 'dsh-session-md-export-status', role: 'status' }, status),
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-session-md-export-button',
            'data-phase': phase,
            title: status || action,
            'aria-label': action,
            'aria-busy': busy,
            disabled: busy,
            onClick: () => request(sessionId),
          },
          icon(busy ? 'working' : failed ? 'error' : phase === 'done' ? 'done' : 'download'),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      /**
       * Mount the control and route both gestures (button and `/md`) to one
       * downloader, so the Session header and the command never diverge.
       * @param {object} ctx - browser context carrying slots and locale.
       */
      apply(ctx) {
        const store = createStore()
        /** @type {Map<string, AbortController>} */
        const active = new Map()
        const resetTimers = new Map()

        function clearStatusTimer(key) {
          window.clearTimeout(resetTimers.get(key))
          resetTimers.delete(key)
        }

        function showResult(key, entry) {
          store.set(key, entry)
          resetTimers.set(key, window.setTimeout(() => {
            resetTimers.delete(key)
            store.set(key, undefined)
          }, entry.phase === 'done' ? 3000 : 8000))
        }

        /**
         * Fetch the rendered document and hand it to the browser.
         * @param {string} sessionId - Session to export.
         */
        async function requestExport(sessionId) {
          const key = String(sessionId)
          if (active.has(key)) return
          clearStatusTimer(key)
          const controller = new AbortController()
          active.set(key, controller)
          store.set(key, { phase: 'working' })
          try {
            const query = new URLSearchParams({ sessionId: key })
            const response = await fetch(`${ROUTE}?${query.toString()}`, {
              signal: controller.signal,
            })
            controller.signal.throwIfAborted()
            if (!response.ok || !/^text\/markdown(?:\s*;|$)/iu.test(response.headers.get('content-type') ?? '')) {
              showResult(key, { phase: 'error', errorKey: exportErrorKey(response.status) })
              await response.body?.cancel().catch(() => {})
              return
            }
            const blob = await response.blob()
            controller.signal.throwIfAborted()
            saveBlob(blob, filenameFrom(response.headers.get('content-disposition')) ?? `${key}.md`)
            showResult(key, { phase: 'done' })
          } catch {
            if (controller.signal.aborted) return
            showResult(key, { phase: 'error', errorKey: 'error.failed' })
          } finally {
            active.delete(key)
          }
        }

        ctx.effect(
          () => ctx.locale.register(NS, { zh, en }),
          'session-md-export: browser dictionaries',
        )

        ctx.effect(() => () => {
          for (const controller of active.values()) controller.abort()
          for (const key of resetTimers.keys()) clearStatusTimer(key)
        }, 'session-md-export: downloader lifecycle')

        // The Client command service publishes this only after Host admission.
        ctx.on('command/executed', (sessionId, commandName, result) => {
          if (commandName === 'md' && result?.kind === 'success') void requestExport(sessionId)
        })

        ctx.slots.inject('conversation.session.header.utilities', () =>
          ctx.slots.register(
            {
              name: 'conversation.session.header.utilities',
              id: 'session-md-export',
              order: 25,
              locale: NS,
              inject: () => ({ requestExport, statusStore: store }),
            },
            ExportButton,
          ),
        )
      },
    }
  },
})
