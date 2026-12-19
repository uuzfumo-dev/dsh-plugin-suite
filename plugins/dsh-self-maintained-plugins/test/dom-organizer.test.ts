import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mountDomOrganizer } from '../src/dom-organizer.ts'
import { resolveMessages } from '../src/locales.ts'
import { createSelfMaintainedStore } from '../src/store.ts'

// Minimal spec-aligned DOM shim for exercising mountDomOrganizer without extra dependencies.
class FakeNode {
  parentNode: FakeElement | null = null
  childNodes: FakeNode[] = []
  private listeners = new Map<string, Set<(event: any) => void>>()

  get parentElement(): FakeElement | null {
    return this.parentNode
  }

  get isConnected(): boolean {
    let cur: FakeNode | null = this
    while (cur) {
      if (cur instanceof FakeDocument) return true
      cur = cur.parentNode
    }
    return false
  }

  contains(other: unknown): boolean {
    let cur = other as FakeNode | null
    while (cur) {
      if (cur === this) return true
      cur = cur.parentNode
    }
    return false
  }

  appendChild<T extends FakeNode>(node: T): T {
    if (node.parentNode) node.parentNode.removeChild(node)
    node.parentNode = this as unknown as FakeElement
    this.childNodes.push(node)
    return node
  }

  insertBefore<T extends FakeNode>(node: T, ref: FakeNode | null): T {
    if (!ref) return this.appendChild(node)
    if (node.parentNode) node.parentNode.removeChild(node)
    const idx = this.childNodes.indexOf(ref)
    if (idx < 0) throw new Error('Reference node is not a child of this node')
    node.parentNode = this as unknown as FakeElement
    this.childNodes.splice(idx, 0, node)
    return node
  }

  removeChild<T extends FakeNode>(node: T): T {
    const idx = this.childNodes.indexOf(node)
    if (idx < 0) throw new Error('NotFoundError: The node to be removed is not a child of this node')
    this.childNodes.splice(idx, 1)
    node.parentNode = null
    return node
  }

  remove(): void {
    this.parentNode?.removeChild(this)
  }

  addEventListener(type: string, fn: (event: any) => void): void {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(fn)
  }

  removeEventListener(type: string, fn: (event: any) => void): void {
    this.listeners.get(type)?.delete(fn)
  }

  dispatchEvent(event: { type: string; [key: string]: any }): void {
    let stopped = false
    const ev = {
      ...event,
      target: event.target ?? this,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true },
      stopPropagation() { stopped = true },
    }
    let cur: FakeNode | null = this
    while (cur) {
      const fns = cur.listeners.get(ev.type)
      if (fns) {
        for (const fn of [...fns]) fn(ev)
      }
      if (stopped) break
      cur = cur.parentNode
    }
  }
}

class FakeElement extends FakeNode {
  readonly tagName: string
  private attrs = new Map<string, string>()
  private _text = ''
  hidden = false
  type = ''
  title = ''
  className = ''

  constructor(tagName: string) {
    super()
    this.tagName = tagName.toUpperCase()
  }

  get children(): FakeElement[] {
    return this.childNodes.filter((n): n is FakeElement => n instanceof FakeElement)
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null
  }

  get firstElementChild(): FakeElement | null {
    return this.children[0] ?? null
  }

  get lastElementChild(): FakeElement | null {
    const list = this.children
    return list[list.length - 1] ?? null
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text
    return this.children.map(c => c.textContent).join('')
  }

  set textContent(value: string) {
    this._text = value
    this.childNodes = []
  }

  set innerHTML(html: string) {
    this.childNodes = []
    this._text = ''
    if (html.includes('dsh-sm-move-label')) {
      const span = new FakeElement('span')
      span.className = 'dsh-sm-move-label'
      this.appendChild(span)
    }
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name)
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name)
  }

  matches(selector: string): boolean {
    return selector.split(',').some(part => matchesSingle(this, part.trim()))
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this
    while (cur) {
      if (cur.matches(selector)) return cur
      cur = cur.parentElement
    }
    return null
  }

  querySelectorAll(selector: string): FakeElement[] {
    const results: FakeElement[] = []
    if (selector.startsWith(':scope > ')) {
      const childSel = selector.slice(':scope > '.length).trim()
      for (const child of this.children) {
        if (child.matches(childSel)) results.push(child)
      }
      return results
    }
    const parts = selector.split(/\s+/).filter(Boolean)
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (matchesChain(child, parts, this)) results.push(child)
        walk(child)
      }
    }
    walk(this)
    return results
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
}

class FakeLIElement extends FakeElement {
  constructor() { super('li') }
}

class FakeUListElement extends FakeElement {
  constructor() { super('ul') }
}

class FakeButtonElement extends FakeElement {
  constructor() { super('button') }
}

class FakeDocument extends FakeElement {
  readonly body: FakeElement
  constructor() {
    super('#document')
    this.body = new FakeElement('body')
    this.appendChild(this.body)
  }

  createElement(tag: string): FakeElement {
    const lower = tag.toLowerCase()
    if (lower === 'li') return new FakeLIElement()
    if (lower === 'ul') return new FakeUListElement()
    if (lower === 'button') return new FakeButtonElement()
    return new FakeElement(lower)
  }
}

function matchesSingle(el: FakeElement, sel: string): boolean {
  let rest = sel
  const tagMatch = rest.match(/^[a-zA-Z0-9]+/)
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false
    rest = rest.slice(tagMatch[0].length)
  }
  while (rest.length > 0) {
    if (rest.startsWith(':not(')) {
      const end = rest.indexOf(')')
      const inner = rest.slice(5, end)
      if (matchesSingle(el, inner)) return false
      rest = rest.slice(end + 1)
    } else if (rest.startsWith('.')) {
      const m = rest.match(/^\.([a-zA-Z0-9_-]+)/)
      if (!m) return false
      if (!el.className.split(/\s+/).includes(m[1])) return false
      rest = rest.slice(m[0].length)
    } else if (rest.startsWith('[')) {
      const m = rest.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/)
      if (!m) return false
      const attrVal = el.getAttribute(m[1])
      if (m[2] !== undefined ? attrVal !== m[2] : attrVal === null) return false
      rest = rest.slice(m[0].length)
    } else {
      return false
    }
  }
  return true
}

function matchesChain(el: FakeElement, parts: string[], root: FakeElement): boolean {
  if (!matchesSingle(el, parts[parts.length - 1])) return false
  let cur: FakeElement | null = el.parentElement
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    let matched = false
    while (cur && cur !== root) {
      if (matchesSingle(cur, parts[i])) {
        matched = true
        cur = cur.parentElement
        break
      }
      cur = cur.parentElement
    }
    if (!matched) return false
  }
  return true
}

function installGlobals() {
  const prev = {
    Node: globalThis.Node,
    Element: globalThis.Element,
    HTMLElement: globalThis.HTMLElement,
    HTMLLIElement: globalThis.HTMLLIElement,
    HTMLUListElement: globalThis.HTMLUListElement,
    HTMLButtonElement: globalThis.HTMLButtonElement,
  }
  Object.assign(globalThis, {
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLLIElement: FakeLIElement,
    HTMLUListElement: FakeUListElement,
    HTMLButtonElement: FakeButtonElement,
  })
  return () => { Object.assign(globalThis, prev) }
}

function buildPluginCard(doc: FakeDocument, pkgName: string, displayTitle: string, onOpen: () => void): FakeLIElement {
  const li = doc.createElement('li') as FakeLIElement
  li.setAttribute('data-plugin-package', pkgName)
  const head = doc.createElement('div')
  const icon = doc.createElement('span')
  const main = doc.createElement('div')
  const openBtn = doc.createElement('button')
  openBtn.textContent = displayTitle
  openBtn.addEventListener('click', onOpen)
  main.appendChild(openBtn)
  const cardEnd = doc.createElement('div')
  const toggle = doc.createElement('span')
  const switchEl = doc.createElement('button')
  switchEl.setAttribute('role', 'switch')
  toggle.appendChild(switchEl)
  cardEnd.appendChild(toggle)
  head.appendChild(icon)
  head.appendChild(main)
  head.appendChild(cardEnd)
  li.appendChild(head)
  return li
}

describe('mountDomOrganizer', () => {
  it('adds self-maintained group, supports two-way move by click and drag, keeps React DOM integrity, and cleans up on dispose', () => {
    const restore = installGlobals()
    try {
      const doc = new FakeDocument()
      const panel = doc.createElement('section')
      panel.setAttribute('data-plugin-panel', '')

      // Unrelated official group must remain untouched.
      const basicGroup = doc.createElement('section')
      basicGroup.setAttribute('data-plugin-group', 'basic')
      const basicHead = doc.createElement('div')
      basicHead.appendChild(doc.createElement('h3'))
      basicGroup.appendChild(basicHead)
      basicGroup.appendChild(doc.createElement('ul'))
      panel.appendChild(basicGroup)

      // Installed bundles group.
      const bundlesGroup = doc.createElement('section')
      bundlesGroup.setAttribute('data-plugin-group', 'bundles')
      const groupHead = doc.createElement('div')
      const h3 = doc.createElement('h3')
      h3.textContent = '已安装插件'
      groupHead.appendChild(h3)
      const ul = doc.createElement('ul') as FakeUListElement

      let cardOpenClicks = 0
      const cardA = buildPluginCard(doc, 'dsh-bdpan', '百度网盘', () => { cardOpenClicks += 1 })
      const cardB = buildPluginCard(doc, 'dsh-streaming-latex', 'LaTeX 流式渲染', () => { cardOpenClicks += 1 })
      ul.appendChild(cardA)
      ul.appendChild(cardB)
      bundlesGroup.appendChild(groupHead)
      bundlesGroup.appendChild(ul)
      panel.appendChild(bundlesGroup)
      doc.body.appendChild(panel)

      let lang = 'zh'
      const store = createSelfMaintainedStore({
        fetchImpl: async () => new Response(JSON.stringify({ packages: [], initialized: true, updatedAt: 1 }), { status: 200 }),
        storage: null,
        win: null,
      })

      const organizer = mountDomOrganizer({
        doc: doc as unknown as Document,
        store,
        getMessages: () => resolveMessages(lang),
      })

      // Official group untouched.
      assert.equal(basicGroup.hasAttribute('data-dsh-sm-enhanced'), false)

      // Bundles group enhanced with self-maintained header & empty state.
      assert.equal(bundlesGroup.getAttribute('data-dsh-sm-enhanced'), 'true')
      const selfHeader = ul.querySelector('[data-dsh-sm-role="self-header"]')
      const emptySelf = ul.querySelector('[data-dsh-sm-role="empty-self"]')
      const emptyInstalled = ul.querySelector('[data-dsh-sm-role="empty-installed"]')
      assert.ok(selfHeader)
      assert.equal(selfHeader.querySelector('h3')?.textContent, '自维护插件')
      assert.equal(emptySelf?.hidden, false)
      assert.equal(emptyInstalled?.hidden, true)
      assert.equal(groupHead.querySelector('[data-dsh-sm-count="installed"]')?.textContent, '2')
      assert.equal(selfHeader.querySelector('[data-dsh-sm-count="self-maintained"]')?.textContent, '0')

      // Click move button on cardA -> moves to self-maintained WITHOUT opening detail page.
      const moveBtnA = cardA.querySelector('[data-dsh-sm-move-btn="true"]')
      assert.ok(moveBtnA)
      moveBtnA.dispatchEvent({ type: 'click' })
      organizer.sync()

      assert.equal(cardOpenClicks, 0)
      assert.equal(cardA.getAttribute('data-dsh-sm-group'), 'self-maintained')
      assert.equal(cardB.getAttribute('data-dsh-sm-group'), 'installed')
      // Critical React safety invariant: cardA NEVER changed parentElement!
      assert.equal(cardA.parentElement, ul)
      assert.equal(cardB.parentElement, ul)
      assert.equal(emptySelf?.hidden, true)
      assert.equal(emptyInstalled?.hidden, true)
      assert.equal(groupHead.querySelector('[data-dsh-sm-count="installed"]')?.textContent, '1')
      assert.equal(selfHeader.querySelector('[data-dsh-sm-count="self-maintained"]')?.textContent, '1')

      // Drag cardB onto self-header -> moves cardB to self-maintained, showing empty-installed!
      const transferData = new Map<string, string>()
      const dataTransfer = {
        effectAllowed: '',
        dropEffect: '',
        setData(k: string, v: string) { transferData.set(k, v) },
        getData(k: string) { return transferData.get(k) ?? '' },
      }
      cardB.dispatchEvent({ type: 'dragstart', dataTransfer, target: cardB })
      selfHeader.dispatchEvent({ type: 'dragover', dataTransfer })
      selfHeader.dispatchEvent({ type: 'drop', dataTransfer })
      cardB.dispatchEvent({ type: 'dragend' })
      organizer.sync()

      assert.equal(cardB.getAttribute('data-dsh-sm-group'), 'self-maintained')
      assert.equal(emptyInstalled?.hidden, false)
      assert.equal(groupHead.querySelector('[data-dsh-sm-count="installed"]')?.textContent, '0')
      assert.equal(selfHeader.querySelector('[data-dsh-sm-count="self-maintained"]')?.textContent, '2')

      // Click move button on cardA again -> moves back to installed!
      moveBtnA.dispatchEvent({ type: 'click' })
      organizer.sync()
      assert.equal(cardA.getAttribute('data-dsh-sm-group'), 'installed')
      assert.equal(emptyInstalled?.hidden, true)
      assert.equal(groupHead.querySelector('[data-dsh-sm-count="installed"]')?.textContent, '1')
      assert.equal(selfHeader.querySelector('[data-dsh-sm-count="self-maintained"]')?.textContent, '1')

      // Simulate React uninstalling cardB via ul.removeChild(cardB) — must NEVER throw!
      assert.doesNotThrow(() => { ul.removeChild(cardB) })
      organizer.sync()
      assert.equal(selfHeader.querySelector('[data-dsh-sm-count="self-maintained"]')?.textContent, '0')
      assert.equal(emptySelf?.hidden, false)

      // Locale switch updates headings cleanly.
      lang = 'en'
      organizer.sync()
      assert.equal(selfHeader.querySelector('h3')?.textContent, 'Self-Maintained Plugins')

      // Dispose cleans up 100% of injected nodes & attributes.
      organizer.dispose()
      store.dispose()
      assert.equal(bundlesGroup.hasAttribute('data-dsh-sm-enhanced'), false)
      assert.equal(ul.hasAttribute('data-dsh-sm-list'), false)
      assert.equal(ul.querySelector('[data-dsh-sm-injected="true"]'), null)
      assert.equal(cardA.querySelector('[data-dsh-sm-move-btn="true"]'), null)
      assert.equal(cardA.hasAttribute('data-dsh-sm-group'), false)
      assert.equal(cardA.hasAttribute('draggable'), false)
    } finally {
      restore()
    }
  })

  it('never enters a MutationObserver feedback loop when textContent or injected nodes mutate', async () => {
    const restore = installGlobals()
    const prevMO = globalThis.MutationObserver
    try {
      const recordsQueue: any[] = []
      let observerCallbacks = 0
      let activeObserver: { cb: (records: any[]) => void; flushScheduled: boolean } | null = null

      const recordMutation = (target: FakeNode, addedNodes: FakeNode[] = [], removedNodes: FakeNode[] = []): void => {
        if (!activeObserver) return
        recordsQueue.push({ target, addedNodes, removedNodes })
        if (!activeObserver.flushScheduled) {
          activeObserver.flushScheduled = true
          queueMicrotask(() => {
            if (!activeObserver) return
            activeObserver.flushScheduled = false
            if (recordsQueue.length === 0) return
            const batch = recordsQueue.splice(0, recordsQueue.length)
            observerCallbacks += 1
            activeObserver.cb(batch)
          })
        }
      }

      class FakeMutationObserver {
        private cb: (records: any[]) => void
        constructor(cb: (records: any[]) => void) {
          this.cb = cb
        }
        observe(): void {
          activeObserver = { cb: this.cb, flushScheduled: false }
        }
        takeRecords(): any[] {
          return recordsQueue.splice(0, recordsQueue.length)
        }
        disconnect(): void {
          recordsQueue.length = 0
          activeObserver = null
        }
      }

      // Hook DOM mutations to simulate real browser childList notifications (including textContent writes!).
      const origAppend = FakeNode.prototype.appendChild
      const origInsert = FakeNode.prototype.insertBefore
      const origRemove = FakeNode.prototype.removeChild
      const textDesc = Object.getOwnPropertyDescriptor(FakeElement.prototype, 'textContent')!
      let textWrites = 0

      FakeNode.prototype.appendChild = function <T extends FakeNode>(node: T): T {
        const res = origAppend.call(this, node) as T
        recordMutation(this, [node], [])
        return res
      }
      FakeNode.prototype.insertBefore = function <T extends FakeNode>(node: T, ref: FakeNode | null): T {
        const res = origInsert.call(this, node, ref) as T
        recordMutation(this, [node], [])
        return res
      }
      FakeNode.prototype.removeChild = function <T extends FakeNode>(node: T): T {
        const res = origRemove.call(this, node) as T
        recordMutation(this, [], [node])
        return res
      }
      Object.defineProperty(FakeElement.prototype, 'textContent', {
        get: textDesc.get,
        set(value: string) {
          textWrites += 1
          textDesc.set!.call(this, value)
          // Simulate browser replacing Text node -> childList mutation!
          recordMutation(this, [new FakeNode()], [new FakeNode()])
        },
        configurable: true,
      })

      Object.assign(globalThis, { MutationObserver: FakeMutationObserver })

      try {
        const doc = new FakeDocument()
        const panel = doc.createElement('section')
        panel.setAttribute('data-plugin-panel', '')
        const bundlesGroup = doc.createElement('section')
        bundlesGroup.setAttribute('data-plugin-group', 'bundles')
        const groupHead = doc.createElement('div')
        const h3 = doc.createElement('h3')
        h3.textContent = '已安装插件'
        groupHead.appendChild(h3)
        const ul = doc.createElement('ul') as FakeUListElement
        ul.appendChild(buildPluginCard(doc, 'dsh-bdpan', '百度网盘', () => {}))
        bundlesGroup.appendChild(groupHead)
        bundlesGroup.appendChild(ul)
        panel.appendChild(bundlesGroup)
        doc.body.appendChild(panel)

        const store = createSelfMaintainedStore({
          fetchImpl: async () => new Response(JSON.stringify({ packages: [], initialized: true, updatedAt: 1 }), { status: 200 }),
          storage: null,
          win: null,
        })

        const organizer = mountDomOrganizer({
          doc: doc as unknown as Document,
          store,
          getMessages: () => resolveMessages('zh'),
        })

        const writesAfterMount = textWrites
        await new Promise(resolve => setTimeout(resolve, 40))

        // Must NOT trigger any runaway observer loop!
        assert.equal(observerCallbacks, 0)

        // Calling sync() again when nothing changed must perform 0 textContent writes.
        organizer.sync()
        assert.equal(textWrites, writesAfterMount)

        // Simulate an unrelated chat message node added outside [data-plugin-panel]: must NOT trigger sync!
        const chatDiv = doc.createElement('div')
        doc.body.appendChild(chatDiv)
        await new Promise(resolve => setTimeout(resolve, 40))
        assert.equal(textWrites, writesAfterMount)

        // Simulate React adding a new plugin card inside bundles: MUST sync cleanly once and stop.
        const newCard = buildPluginCard(doc, 'dsh-streaming-latex', 'LaTeX', () => {})
        ul.appendChild(newCard)
        await new Promise(resolve => setTimeout(resolve, 40))
        assert.equal(newCard.getAttribute('data-dsh-sm-group'), 'installed')
        assert.equal(groupHead.querySelector('[data-dsh-sm-count="installed"]')?.textContent, '2')

        organizer.dispose()
        store.dispose()
      } finally {
        FakeNode.prototype.appendChild = origAppend
        FakeNode.prototype.insertBefore = origInsert
        FakeNode.prototype.removeChild = origRemove
        Object.defineProperty(FakeElement.prototype, 'textContent', textDesc)
      }
    } finally {
      Object.assign(globalThis, { MutationObserver: prevMO })
      restore()
    }
  })
})
