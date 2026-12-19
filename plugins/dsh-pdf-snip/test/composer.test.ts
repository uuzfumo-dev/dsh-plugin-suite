import test from 'node:test'
import assert from 'node:assert/strict'
import {
  appendOffset,
  deliverSnipToComposer,
  foldClipboardOffset,
  workspaceRelativePath,
} from '../src/composer.ts'
import type {
  ConversationService,
  DshClientContext,
  InputSnapshot,
  ReferenceInsertPayload,
  SessionContext,
  SessionInputFacade,
} from '../src/types.ts'

test('workspaceRelativePath extracts POSIX relative paths inside root only', () => {
  assert.equal(workspaceRelativePath('/ws/project', '/ws/project/docs/a.pdf'), 'docs/a.pdf')
  assert.equal(workspaceRelativePath('/ws/project/', '/ws/project/a.pdf'), 'a.pdf')
  assert.equal(workspaceRelativePath('/ws/project', '/ws/project2/a.pdf'), undefined)
  assert.equal(workspaceRelativePath('/ws/project', '/ws/project'), undefined)
  assert.equal(workspaceRelativePath(undefined, '/ws/project/a.pdf'), undefined)
})

test('foldClipboardOffset & appendOffset fold existing chips and claimed commands', () => {
  // Draft: "@docs/a.md hello" where chip "@docs/a.md" has length 10 -> 1 placeholder char
  assert.equal(
    foldClipboardOffset('@docs/a.md hello', [{ offset: 0, length: 10 }], 16),
    7,
  )
  // Claimed command "/goal " + chip "[a.pdf p.1]" (len 11) + " check"
  // Claim token "/goal" (len 5) -> 1 char; " " (1) + chip (1) + " check" (6) = 9
  const snap: InputSnapshot = {
    draft: '/goal [a.pdf p.1] check',
    phase: 'claimed',
    claim: { token: '/goal ' },
    occurrences: [{ offset: 6, length: 11 }],
  }
  assert.equal(appendOffset(snap), 9)
})

function makeFakeContext(options: {
  initialDraft?: string
  initialPhase?: InputSnapshot['phase']
  subagent?: { address?: { mode?: string }; parentAvailable?: boolean } | null
  addAttachmentsResult?: boolean
  workspaceRoot?: string
  hasConversation?: boolean
} = {}) {
  let snapshot: InputSnapshot = {
    draft: options.initialDraft ?? '',
    draftRev: 1,
    occurrences: [],
    phase: options.initialPhase ?? 'plain',
  }
  const attachedIds: string[] = []
  const releasedIds: string[] = []
  const insertedChips: Array<{ ref: ReferenceInsertPayload; span: { start: number; end: number; draftRev: number } }> = []
  let focused = false
  let uploadedImagesFlag: boolean | undefined

  const actx: SessionContext = {
    emit(eventName, payload) {
      if (eventName === 'slash/input-insert-text') {
        const p = payload as { text: string }
        snapshot = { ...snapshot, draft: snapshot.draft + p.text, draftRev: (snapshot.draftRev ?? 0) + 1 }
      }
    },
  }

  const inputFacade: SessionInputFacade = {
    state: { getSnapshot: () => snapshot },
    addAttachments(ids) {
      if (options.addAttachmentsResult === false) return false
      attachedIds.push(...ids)
      return true
    },
    insertReference(ref, span) {
      insertedChips.push({ ref, span })
      const nextDraft = snapshot.draft + ref.clipboardText
      snapshot = {
        ...snapshot,
        draft: nextDraft,
        draftRev: (snapshot.draftRev ?? 0) + 1,
        occurrences: [...(snapshot.occurrences ?? []), { offset: snapshot.draft.length, length: ref.clipboardText.length }],
      }
      return true
    },
    setDraft(text) {
      snapshot = { ...snapshot, draft: text, draftRev: (snapshot.draftRev ?? 0) + 1 }
    },
    focus() {
      focused = true
    },
  }

  const conversation: ConversationService = {
    input: { for: () => inputFacade },
    createDrafts(_sessionId, files, uploadImages) {
      uploadedImagesFlag = uploadImages
      return files.map((_, i) => ({ id: `draft-${i + 1}` }))
    },
    releaseDraftAttachments(drafts) {
      releasedIds.push(...drafts.map(d => d.id))
    },
  }

  const ctx: DshClientContext = {
    slots: { inject: () => () => {}, register: () => () => {} },
    sessions: {
      scope: () => actx,
      binding: () => ({
        session: {
          getSnapshot: () => ({ subagent: options.subagent ?? null }),
        },
      }),
    },
    effect() {},
    get(name: string): any {
      if (name === 'conversation') return options.hasConversation === false ? undefined : conversation
      if (name === 'workspaces' && options.workspaceRoot !== undefined) {
        return {
          list: {
            getSnapshot: () => ({
              phase: 'ready',
              state: 'idle',
              items: [{ path: options.workspaceRoot!, sessionIds: ['s1'] }],
            }),
          },
        }
      }
      return undefined
    },
  }

  return {
    ctx,
    get attachedIds() { return attachedIds },
    get releasedIds() { return releasedIds },
    get insertedChips() { return insertedChips },
    get focused() { return focused },
    get uploadedImagesFlag() { return uploadedImagesFlag },
    get draft() { return snapshot.draft },
  }
}

test('deliverSnipToComposer attaches PNG, inserts page chip, and focuses composer', async () => {
  const env = makeFakeContext({
    initialDraft: '请解释一下',
    workspaceRoot: '/ws/study',
  })
  const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })
  const file = new File([blob], 'notes-p12.png', { type: 'image/png' })

  const result = await deliverSnipToComposer(
    env.ctx,
    's1',
    '/ws/study/math/notes.pdf',
    file,
    blob,
    'p.12',
    async () => { throw new Error('clipboard should not be called') },
  )

  assert.equal(result.mode, 'attached')
  assert.equal(result.chipInserted, true)
  assert.equal(result.label, 'notes.pdf p.12')
  assert.deepEqual(env.attachedIds, ['draft-1'])
  assert.equal(env.uploadedImagesFlag, true)
  assert.equal(env.focused, true)
  assert.equal(env.insertedChips.length, 1)
  assert.equal(env.insertedChips[0].ref.source, 'reference')
  assert.equal(env.insertedChips[0].ref.label, 'notes.pdf p.12')
  assert.equal(env.insertedChips[0].ref.ref, '[math/notes.pdf p.12]')
  assert.equal(env.insertedChips[0].ref.appearance, undefined)
  // Separator space should have been inserted before the chip
  assert.equal(env.draft, '请解释一下 [math/notes.pdf p.12]')
})

test('deliverSnipToComposer releases draft and falls back to clipboard if composer refuses', async () => {
  const env = makeFakeContext({ addAttachmentsResult: false })
  const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })
  const file = new File([blob], 'paper-p2.png', { type: 'image/png' })
  let clipboardBlob: Blob | undefined

  const result = await deliverSnipToComposer(
    env.ctx,
    's1',
    '/tmp/paper.pdf',
    file,
    blob,
    'p.2',
    async (b) => { clipboardBlob = b; return true },
  )

  assert.equal(result.mode, 'clipboard')
  assert.equal(result.reason, 'composer-refused')
  assert.deepEqual(env.releasedIds, ['draft-1'])
  assert.equal(clipboardBlob, blob)
})

test('deliverSnipToComposer falls back to clipboard when composer is locked or session is read-only subagent', async () => {
  const locked = makeFakeContext({ initialPhase: 'submitting' })
  const blob = new Blob([new Uint8Array([1])], { type: 'image/png' })
  const file = new File([blob], 'a-p1.png', { type: 'image/png' })
  let copied = false

  const r1 = await deliverSnipToComposer(locked.ctx, 's1', '/tmp/a.pdf', file, blob, 'p.1', async () => {
    copied = true
    return true
  })
  assert.equal(r1.mode, 'clipboard')
  assert.equal(r1.reason, 'composer-locked')
  assert.equal(copied, true)

  const readonly = makeFakeContext({ subagent: { address: { mode: 'one-shot' } } })
  const r2 = await deliverSnipToComposer(readonly.ctx, 's1', '/tmp/a.pdf', file, blob, 'p.1', async () => true)
  assert.equal(r2.mode, 'clipboard')
  assert.equal(r2.reason, 'session-readonly')

  // Continuable subagent with live parent SHOULD attach with uploadImages=false
  const continuable = makeFakeContext({
    subagent: { address: { mode: 'continuable' }, parentAvailable: true },
  })
  const r3 = await deliverSnipToComposer(continuable.ctx, 's1', '/tmp/a.pdf', file, blob, 'p.1', async () => false)
  assert.equal(r3.mode, 'attached')
  assert.equal(continuable.uploadedImagesFlag, false)
})
