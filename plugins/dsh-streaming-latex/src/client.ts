import { sessionFilePath } from './helpers.ts'
import { mountPluginStyles } from './styles.ts'
import { StreamingAssistantNodeView, StreamingReasoningBody } from './AssistantNodeView.tsx'

export const inject = ['slots', 'sessions']

export function apply(ctx: any): void {
  ctx.effect(() => mountPluginStyles(), 'dsh-streaming-latex: styles')

  // Override expanded reasoning body (official priority is 100; lower renders).
  ctx.slots.inject('conversation.chat.reasoning.body', () => ctx.slots.register({
    name: 'conversation.chat.reasoning.body',
    priority: 50,
    locale: 'chat',
  }, StreamingReasoningBody))

  // Override assistant-step chat node (official priority is 0; lower renders).
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'assistant-step',
    priority: -10,
    locale: 'chat',
    inject: (sessionId: string) => ({
      resolveFilePath: sessionFilePath(ctx, sessionId),
      fileMentions: (owner: unknown, getFileTriggerProps: unknown) =>
        ctx.get('chatFileMentions')?.forClosing?.(owner, sessionId, getFileTriggerProps),
    }),
  }, StreamingAssistantNodeView))
}
