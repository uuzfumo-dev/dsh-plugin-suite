/**
 * DSH `uiConversation.userText` rule transforming `[dsh-exp:...]` tokens into clickable chips.
 */
import { parseExperimentFieldRefs } from '../shared/ref-format.ts'
import type { UserTextTransformRule } from './types.ts'

export const EXP_REF_USER_TEXT_ID = 'dsh-experiment-workbench-ref'

export const experimentRefUserTextRule: UserTextTransformRule = {
  id: EXP_REF_USER_TEXT_ID,
  priority: 100,
  transform(nodes) {
    const out: any[] = []
    for (const node of nodes) {
      if (node?.type !== 'text' || typeof node.text !== 'string') {
        out.push(node)
        continue
      }
      const text: string = node.text
      const matches = parseExperimentFieldRefs(text)
      if (matches.length === 0) {
        out.push(node)
        continue
      }
      let cursor = 0
      for (const m of matches) {
        if (m.start > cursor) {
          out.push({ type: 'text', text: text.slice(cursor, m.start) })
        }
        out.push({
          type: EXP_REF_USER_TEXT_ID,
          ref: m,
        })
        cursor = m.end
      }
      if (cursor < text.length) {
        out.push({ type: 'text', text: text.slice(cursor) })
      }
    }
    return out
  },
}
