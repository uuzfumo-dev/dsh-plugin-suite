/**
 * Client navigation & chat scroll-position preservation (PRD Section 3.1).
 *
 * When entering the full Workbench panel from a Conversation, captures the conversation
 * scroll container's `scrollTop`; when returning to Conversation, restores the exact scrollTop.
 */
import { WORKBENCH_PANEL_ID, WORKBENCH_TAB_KIND } from '../shared/types.ts'
import type { DshClientContext } from './types.ts'

export type WorkbenchTabView = 'review' | 'run' | 'report'

export interface WorkbenchNavState {
  readonly experimentId: string | null
  readonly version: number | null
  readonly view: WorkbenchTabView
  readonly highlightFieldPath: string | null
  readonly lastSessionId: string | null
  readonly savedChatScrollTop: number | null
  readonly revisionCounter: number
}

let state: WorkbenchNavState = {
  experimentId: null,
  version: null,
  view: 'review',
  highlightFieldPath: null,
  lastSessionId: null,
  savedChatScrollTop: null,
  revisionCounter: 0,
}

const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // ignore
    }
  }
}

export function getWorkbenchNavState(): WorkbenchNavState {
  return state
}

export function subscribeWorkbenchNav(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function captureConversationScroll(): number | null {
  if (typeof document === 'undefined') return null
  const scroller = document.querySelector<HTMLElement>('[data-conversation-scroll]')
  if (!scroller) return null
  return scroller.scrollTop
}

export function restoreConversationScroll(scrollTop: number | null): void {
  if (scrollTop === null || typeof document === 'undefined') return
  let attempts = 0
  const applyScroll = () => {
    const scroller = document.querySelector<HTMLElement>('[data-conversation-scroll]')
    if (scroller) {
      scroller.scrollTop = scrollTop
      return
    }
    attempts += 1
    if (attempts < 15) {
      requestAnimationFrame(applyScroll)
    }
  }
  requestAnimationFrame(applyScroll)
}

export function setWorkbenchSelection(next: Partial<Omit<WorkbenchNavState, 'revisionCounter'>>): void {
  state = {
    ...state,
    ...next,
    revisionCounter: state.revisionCounter + 1,
  }
  emit()
}

export function openWorkbenchMainPanel(
  ctx: DshClientContext,
  opts?: {
    readonly experimentId?: string | null
    readonly version?: number | null
    readonly view?: WorkbenchTabView
    readonly highlightFieldPath?: string | null
    readonly sessionId?: string | null
  },
): void {
  const scrollTop = captureConversationScroll()
  state = {
    ...state,
    experimentId: opts?.experimentId !== undefined ? opts.experimentId : state.experimentId,
    version: opts?.version !== undefined ? opts.version : state.version,
    view: opts?.view ?? (opts?.experimentId ? 'review' : state.view),
    highlightFieldPath: opts?.highlightFieldPath ?? null,
    lastSessionId: opts?.sessionId ?? state.lastSessionId,
    savedChatScrollTop: scrollTop !== null ? scrollTop : state.savedChatScrollTop,
    revisionCounter: state.revisionCounter + 1,
  }
  emit()
  const layout = ctx.get('layout') ?? ctx.layout
  layout?.selectPanel?.(WORKBENCH_PANEL_ID)
}

export function openWorkbenchRightSidebar(
  ctx: DshClientContext,
  opts?: {
    readonly experimentId?: string | null
    readonly version?: number | null
    readonly view?: WorkbenchTabView
    readonly highlightFieldPath?: string | null
    readonly sessionId?: string | null
  },
): void {
  state = {
    ...state,
    experimentId: opts?.experimentId !== undefined ? opts.experimentId : state.experimentId,
    version: opts?.version !== undefined ? opts.version : state.version,
    view: opts?.view ?? (opts?.experimentId ? 'review' : state.view),
    highlightFieldPath: opts?.highlightFieldPath ?? null,
    lastSessionId: opts?.sessionId ?? state.lastSessionId,
    revisionCounter: state.revisionCounter + 1,
  }
  emit()
  const sidebarRight = ctx.get('sidebarRight') ?? ctx.sidebarRight
  const params = {
    experimentId: state.experimentId,
    version: state.version,
    view: state.view,
    highlightFieldPath: state.highlightFieldPath,
  }
  if (opts?.sessionId && sidebarRight?.openTabIn) {
    sidebarRight.openTabIn(opts.sessionId, WORKBENCH_TAB_KIND, { params, revealIfOpened: true })
  } else {
    sidebarRight?.openTab?.(WORKBENCH_TAB_KIND, { params, revealIfOpened: true })
  }
}

export function returnToConversation(ctx: DshClientContext): void {
  const saved = state.savedChatScrollTop
  const layout = ctx.get('layout') ?? ctx.layout
  layout?.selectPanel?.(null)
  restoreConversationScroll(saved)
}
