import { PdfSnipAction } from './PdfSnipAction.tsx'
import { mountPluginStyles } from './styles.ts'
import type { DshClientContext } from './types.ts'
import {
  PDF_SNIP_USER_TEXT_ID,
  fileAddressFor,
  pdfSnipReferenceRule,
  resolveWorkspacePath,
} from './user-text-rule.ts'
import { PdfSnipReferenceNode, scrollToOpenedPdfPage } from './UserTextNode.tsx'

export const inject = ['slots', 'sessions', 'uiConversation']

/**
 * Browser-side entry for `dsh-pdf-snip`.
 * 1. Registers a document-header snip button on `sidebar.right.tab.document.actions`.
 * 2. Registers a `uiConversation.userText` rule + `conversation.user.text.node`
 *    renderer so sent PDF/Office page references stay clickable native chips.
 */
export function apply(ctx: DshClientContext): void {
  ctx.effect(() => mountPluginStyles(), 'dsh-pdf-snip: styles')

  ctx.effect(
    () => ctx.slots.inject('sidebar.right.tab.document.actions', () => ctx.slots.register({
      name: 'sidebar.right.tab.document.actions',
      id: 'dsh-pdf-snip',
      order: -10,
      inject: () => ({ ctx }),
    }, PdfSnipAction)),
    'dsh-pdf-snip: document action',
  )

  const uiConversation = ctx.uiConversation ?? ctx.get('uiConversation')
  if (uiConversation?.userText?.register !== undefined) {
    ctx.effect(
      () => uiConversation.userText!.register(pdfSnipReferenceRule),
      'dsh-pdf-snip: user-text rule',
    )
  }

  ctx.effect(
    () => ctx.slots.inject('conversation.user.text.node', () => ctx.slots.register({
      name: 'conversation.user.text.node',
      key: PDF_SNIP_USER_TEXT_ID,
      priority: 100,
      inject: (sessionId: string) => ({
        resolveFilePath: (path: string): string => {
          const cwd = ctx.sessions.list?.getSnapshot()?.byId?.[sessionId]?.cwd
          return resolveWorkspacePath(cwd, path)
        },
        openPdfPage: (path: string, page: number): void => {
          const cwd = ctx.sessions.list?.getSnapshot()?.byId?.[sessionId]?.cwd
          const address = fileAddressFor(sessionId, cwd, path)
          ctx.get('sidebarRight')?.openResource?.(address)
          scrollToOpenedPdfPage(address, page)
        },
      }),
    }, PdfSnipReferenceNode)),
    'dsh-pdf-snip: user-text node',
  )
}
