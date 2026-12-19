import * as React from 'react'
import { ReferenceChip, UserTextRun } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { optionalService, sourceId } from './clues-shared.ts'

function cloud(size: number) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M7 19h10a5 5 0 0 0 1-9.9 6.6 6.6 0 0 0-12.9 1.3A4.4 4.4 0 0 0 7 19Z" />
    <path d="M8 14h8m-6-3h4" />
  </svg>
}

export function mountCluesDisplay(ctx: any): void {
  optionalService(ctx, 'betterSidebar', sidebar => {
    if (!Array.isArray(sidebar?.features) || !sidebar.features.includes('clues') ||
        typeof sidebar.clues?.registerSourceDisplay !== 'function') return
    // Native text/plain and text/markdown previews already honor the Host's read-only flags.
    const locale = ctx.get?.('locale') ?? ctx.locale
    let current = ''
    let dispose: (() => void) | undefined
    function register() {
      const active = locale?.getLocale?.()?.active
      const name = !active || String(active).startsWith('zh') ? '百度网盘' : 'Baidu Netdisk'
      if (dispose && name === current) return
      dispose?.()
      current = name
      dispose = sidebar.clues.registerSourceDisplay({ sourceId, icon: cloud, name })
    }
    try {
      register()
      const unsubscribe = locale?.subscribe?.(register)
      return () => { unsubscribe?.(); dispose?.(); dispose = undefined }
    } catch (error) {
      dispose?.()
      dispose = undefined
      throw error
    }
  })
}

function sourceName(locale: any): string {
  const active = locale?.getLocale?.()?.active
  return !active || String(active).startsWith('zh') ? '百度网盘' : 'Baidu Netdisk'
}

// One `@` row's pick payload. `workspaceId` rides along because the codec's
// serialize(ref) has no session to resolve it from.
type Pick = { path: string; title: string; directory: boolean; typeId: string; locator: unknown; workspaceId: string }
const mentionSource = 'dsh-bdpan'
const mentionOrder = 1 // After the Host's reference group (files, sessions) and the Sidebar's own groups.
const mentionLimit = 8

function parsePick(value: string | undefined): Pick | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const v = JSON.parse(value)
    return v && typeof v.path === 'string' && typeof v.title === 'string' && typeof v.directory === 'boolean'
      && typeof v.typeId === 'string' && typeof v.workspaceId === 'string' && v.locator ? v as Pick : undefined
  } catch { return undefined }
}

const pickText = (pick: Pick) => `bdpan:${pick.path}${pick.directory ? '/' : ''}`

/**
 * The composer's `@` menu: drive hits under their own "百度网盘" heading, after
 * the Host's "文件与文件夹" group. Rows come from the Sidebar's host search (the
 * drive lives on the Host); a pick inserts a chip whose sent text is the stable
 * `[[dsh-clue:id]]` token once the Sidebar has stored the clue, else `bdpan:<path>`.
 */
export function mountMentionSource(ctx: any): void {
  // The registry is a Host service; request it in a child scope as the token rule does.
  ctx.inject?.(['inputTriggers'], (scope: any) => {
  optionalService(scope, 'betterSidebar', sidebar => {
    const clues = sidebar?.clues
    const api = clues?.api
    const triggers = scope.inputTriggers
    if (typeof api?.search !== 'function' || typeof api.ensure !== 'function' ||
        typeof triggers?.registerSource !== 'function') return
    const locale = scope.get?.('locale') ?? scope.locale
    const source = {
      trigger: '@', name: mentionSource, order: mentionOrder, showGroupTitle: false,
      async candidates(session: { sessionId: string }, { query, signal }: { query: string; signal: AbortSignal }) {
        const text = query.trim()
        const workspaceId = workspaceIdOf(scope, session.sessionId)
        if (!workspaceId || (typeof clues.isSourceEnabled === 'function' && !clues.isSourceEnabled(sourceId))) return []
        let items: any[]
        try {
          // An empty `@` lists the drive root; a keyword (or a drilled `bdpan:<path>/`) searches.
          const result = text
            ? await api.search(workspaceId, { sourceId, query: text, limit: mentionLimit }, signal)
            : typeof api.list === 'function' ? await api.list(workspaceId, { sourceId, limit: mentionLimit }, signal) : { items: [] }
          items = Array.isArray(result?.items) ? result.items : []
        } catch { return [] } // Not signed in or offline: an empty group draws nothing.
        if (signal.aborted) return []
        const section = sourceName(locale)
        return items.flatMap((item: any) => {
          const path = item?.locator?.path, title = item?.title
          if (typeof path !== 'string' || typeof title !== 'string' || !title || typeof item.typeId !== 'string') return []
          const directory = item.locator.directory === true
          return [{
            name: title, label: title, icon: directory ? 'folder' as const : cloud, section,
            value: JSON.stringify({ path, title, directory, typeId: item.typeId, locator: item.locator, workspaceId } satisfies Pick),
            ...(directory ? { drill: true } : {}),
          }]
        })
      },
      onPick({ candidate, action }: { candidate: { value?: string }; action?: string }) {
        const pick = parsePick(candidate.value)
        if (!pick) return undefined
        // A folder row's drill keeps the literal descent text; the Host then
        // searches `bdpan:<path>/`, which lists that directory.
        if (pick.directory && action === 'drill') return { text: pickText(pick), continue: true }
        return {
          insert: {
            source: mentionSource, ref: JSON.stringify(pick), label: pick.title,
            appearance: pick.directory ? 'folder' as const : 'file' as const, clipboardText: pickText(pick),
          },
        }
      },
      codec: {
        clipboardText: (ref: string) => { const pick = parsePick(ref); return pick ? pickText(pick) : ref },
        async serialize(ref: string, signal: AbortSignal) {
          const pick = parsePick(ref)
          if (!pick) return ref
          try {
            const { clue } = await api.ensure(pick.workspaceId, {
              sourceId, typeId: pick.typeId, locator: pick.locator, title: pick.title,
              appearance: pick.directory ? 'folder' : 'file', label: pick.title,
            }, signal)
            if (typeof clue?.id === 'string') return `[[dsh-clue:${clue.id}]]`
          } catch { /* Without a stored clue the plain path still reaches the agent's bdpan tool. */ }
          return pickText(pick)
        },
      },
    }
    return triggers.registerSource(source)
  })
  })
}

// `[[dsh-clue:<id>]]` is the Better Sidebar's stable spelling of a clue. The
// composer shows it as a chip; a UserText rule keeps sent messages doing so,
// the same way the Host decorates `@path` once a Session confirms the path.
const token = /\[\[dsh-clue:([^\s[\]\x00-\x1f\x7f]+)\]\]/g
export const clueTokenRule = {
  id: 'bdpan-clue',
  order: 900,
  match(text: string, from: number) {
    token.lastIndex = from
    const hit = token.exec(text)
    return hit ? { id: 'bdpan-clue', start: hit.index, end: hit.index + hit[0].length, data: { clueId: hit[1] } } : undefined
  },
}

// Clue id → display title, or null when the clue belongs to another source.
// The library is a host round trip; keep it per page load for a few minutes.
type Meta = { title: string } | null
const metas = new Map<string, { at: number; meta: Meta }>()
const ttl = 5 * 60_000

function fresh(clueId: string): Meta | undefined {
  const hit = metas.get(clueId)
  return hit && Date.now() - hit.at < ttl ? hit.meta : undefined
}

// The browser's workspace list names each session's workspace, as the Sidebar does.
function workspaceIdOf(ctx: any, sessionId: string | undefined): string | undefined {
  const snapshot = ctx.get?.('workspaces')?.list?.getSnapshot?.()
  if (!sessionId || snapshot?.phase !== 'ready') return undefined
  const id = snapshot.items?.find((item: any) => item.sessionIds?.includes(sessionId))?.workspaceId
  return typeof id === 'string' && id ? id : undefined
}

async function resolveMeta(ctx: any, clues: any, sessionId: string | undefined, clueId: string, signal?: AbortSignal): Promise<Meta | undefined> {
  const hit = fresh(clueId)
  if (hit !== undefined) return hit
  const workspaceId = workspaceIdOf(ctx, sessionId)
  if (!workspaceId) return undefined
  const library = await clues.api.clues(workspaceId, signal)
  const clue = library?.clues?.find((item: any) => item.id === clueId)
  const meta: Meta = clue?.sourceId === sourceId ? { title: clue.title || clueId } : null
  metas.set(clueId, { at: Date.now(), meta })
  return meta
}

export function mountClueTokens(ctx: any): void {
  // Cordis refuses an undeclared service, so the conversation registry and the
  // slot table are requested here instead of read from the plugin's own context.
  ctx.inject?.(['uiConversation', 'slots'], (scope: any) => {
  optionalService(scope, 'betterSidebar', sidebar => {
    const clues = sidebar?.clues
    const conversation = scope.uiConversation
    if (typeof clues?.api?.clues !== 'function' || typeof conversation?.userText?.register !== 'function'
        || typeof scope.slots?.register !== 'function' || typeof scope.slots?.inject !== 'function') return

    function ClueToken({ node, raw, sessionId }: any) {
      const clueId: string = node.data.clueId
      const [meta, setMeta] = React.useState<Meta | undefined>(() => fresh(clueId))
      React.useEffect(() => {
        const controller = new AbortController()
        let live = true
        const run = () => resolveMeta(scope, clues, sessionId, clueId, controller.signal)
          .then(found => { if (live && found !== undefined) setMeta(found) }, () => {})
        void run()
        // A session whose workspace is not listed yet resolves once the list changes.
        const list = scope.get?.('workspaces')?.list
        const off = typeof list?.subscribe === 'function' ? list.subscribe(run) : undefined
        return () => { live = false; off?.(); controller.abort() }
      }, [clueId, sessionId])
      // Other sources' clues and unknown ids keep their original spelling.
      return meta ? <ReferenceChip appearance="file" label={meta.title} title={`百度网盘 · ${meta.title}`} /> : <UserTextRun text={raw} />
    }

    const disposeRule = conversation.userText.register(clueTokenRule)
    const offSlot = scope.slots.inject('conversation.user.text.node', function* () {
      yield scope.slots.register({ name: 'conversation.user.text.node', key: 'bdpan-clue', priority: 100 }, ClueToken)
    })
    return () => { disposeRule(); if (typeof offSlot === 'function') offSlot() }
  })
  })
}
