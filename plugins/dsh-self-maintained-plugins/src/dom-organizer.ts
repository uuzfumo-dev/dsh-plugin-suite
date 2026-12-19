import { formatMessage, type LocaleMessages } from './locales.ts'
import type { GroupTarget } from './shared.ts'
import type { SelfMaintainedStore } from './store.ts'

const DRAG_MIME = 'application/x-dsh-self-maintained-package'

const ICON_TO_SELF =
  '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
  '<path d="M8 3v7.5M8 10.5L5.25 7.75M8 10.5l2.75-2.75M3 13h10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>'

const ICON_TO_INSTALLED =
  '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
  '<path d="M8 13V5.5M8 5.5L5.25 8.25M8 5.5l2.75 2.75M3 3h10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>'

export interface DomOrganizerOptions {
  readonly doc: Document
  readonly store: SelfMaintainedStore
  readonly getMessages: () => LocaleMessages
}

interface AttachedCard {
  readonly button: HTMLButtonElement
  readonly cleanup: () => void
}

interface AttachedSection {
  readonly section: HTMLElement
  readonly groupHead: HTMLElement | null
  readonly installedCountBadge: HTMLSpanElement | null
  readonly list: HTMLUListElement
  readonly emptyInstalled: HTMLLIElement
  readonly selfHeader: HTMLLIElement
  readonly selfTitle: HTMLHeadingElement
  readonly selfCountBadge: HTMLSpanElement
  readonly emptySelf: HTMLLIElement
  readonly cards: Map<HTMLLIElement, AttachedCard>
  readonly cleanupSection: () => void
}

function findCardEnd(card: HTMLLIElement): HTMLElement | null {
  const head = card.firstElementChild
  if (!head || head.children.length < 3) return null
  const last = head.lastElementChild
  return last instanceof HTMLElement ? last : null
}

function readCardDisplayName(card: HTMLLIElement, fallback: string): string {
  const openBtn = card.querySelector<HTMLButtonElement>('button:not([data-dsh-sm-move-btn])')
  const text = openBtn?.textContent?.trim()
  return text && text.length > 0 ? text : fallback
}

function isInteractiveDragOrigin(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return target.closest('[data-dsh-sm-move-btn], [role="switch"], input, textarea, select') !== null
}

function setTextIfChanged(el: HTMLElement | null, value: string): void {
  if (el && el.textContent !== value) {
    el.textContent = value
  }
}

function setHiddenIfChanged(el: HTMLElement, value: boolean): void {
  if (el.hidden !== value) {
    el.hidden = value
  }
}

function nodeMayAffectPluginList(node: Node): boolean {
  if (!(node instanceof Element)) return false
  if (node.hasAttribute('data-dsh-sm-injected') || node.hasAttribute('data-measuring')) return false
  if (
    node.hasAttribute('data-plugin-panel')
    || node.getAttribute('data-plugin-group') === 'bundles'
    || node.hasAttribute('data-plugin-package')
  ) {
    return true
  }
  return node.querySelector('[data-plugin-panel], [data-plugin-group="bundles"]') !== null
}

function isRelevantMutation(record: MutationRecord): boolean {
  const target = record.target
  if (target instanceof Element) {
    if (target.closest('[data-dsh-sm-injected="true"], [data-measuring]')) {
      return false
    }
    const insidePanel = target.closest('[data-plugin-panel]') !== null
    const hasNonInjectedElement = (nodes: NodeList | readonly Node[]): boolean => {
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i]
        if (!(node instanceof Element)) continue
        if (node.hasAttribute('data-dsh-sm-injected') || node.hasAttribute('data-measuring')) continue
        if (insidePanel || nodeMayAffectPluginList(node)) return true
      }
      return false
    }
    return hasNonInjectedElement(record.addedNodes) || hasNonInjectedElement(record.removedNodes)
  }
  return false
}

/**
 * Organizes the native Installed Plugins (`[data-plugin-group="bundles"]`) list into two visual groups:
 *   1. "已安装插件" (regular installed bundles)
 *   2. "自维护插件" (self-maintained bundles)
 *
 * CRITICAL INVARIANT:
 * Never reparents or removes any React-managed `<li>` node! All package `<li>` nodes stay direct
 * children of React's original `<ul>`, positioned via CSS Flexbox `order`. This guarantees 100%
 * compatibility with React reconciliation, native switches, detail navigation, install highlight,
 * and every plugin's actual runtime functionality.
 */
export function mountDomOrganizer(options: DomOrganizerOptions): { sync: () => void; dispose: () => void } {
  const { doc, store, getMessages } = options
  let disposed = false
  let syncing = false
  let scheduled = false
  let pendingTimer: ReturnType<typeof setTimeout> | null = null
  let observer: MutationObserver | null = null
  let draggingPackage: string | null = null
  let activeDropElement: HTMLElement | null = null
  const sections = new Map<HTMLElement, AttachedSection>()
  const moveTimers = new Map<HTMLLIElement, ReturnType<typeof setTimeout>>()

  function clearDropHighlight(): void {
    if (activeDropElement) {
      activeDropElement.removeAttribute('data-dsh-sm-drop-active')
      activeDropElement = null
    }
  }

  function setDropHighlight(el: HTMLElement | null): void {
    if (activeDropElement === el) return
    clearDropHighlight()
    if (el) {
      el.setAttribute('data-dsh-sm-drop-active', 'true')
      activeDropElement = el
    }
  }

  function flashMovedCard(card: HTMLLIElement): void {
    const prev = moveTimers.get(card)
    if (prev !== undefined) clearTimeout(prev)
    card.setAttribute('data-dsh-sm-just-moved', 'true')
    const timer = setTimeout(() => {
      moveTimers.delete(card)
      card.removeAttribute('data-dsh-sm-just-moved')
    }, 950)
    moveTimers.set(card, timer)
  }

  function performMove(packageName: string, target: GroupTarget, card?: HTMLLIElement): void {
    const currentlySelf = store.has(packageName)
    if ((target === 'self-maintained') === currentlySelf) return
    store.move(packageName, target)
    if (card) flashMovedCard(card)
  }

  function attachDropZone(element: HTMLElement, getTarget: () => GroupTarget): () => void {
    const onDragOver = (event: DragEvent): void => {
      if (!draggingPackage) return
      const target = getTarget()
      const currentIsSelf = store.has(draggingPackage)
      if ((target === 'self-maintained') === currentIsSelf) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
      setDropHighlight(element)
    }

    const onDragLeave = (event: DragEvent): void => {
      if (activeDropElement !== element) return
      const related = event.relatedTarget
      if (related instanceof Node && element.contains(related)) return
      clearDropHighlight()
    }

    const onDrop = (event: DragEvent): void => {
      const pkg = draggingPackage || event.dataTransfer?.getData(DRAG_MIME) || null
      clearDropHighlight()
      if (!pkg) return
      event.preventDefault()
      event.stopPropagation()
      const target = getTarget()
      let matchedCard: HTMLLIElement | undefined
      for (const candidate of doc.querySelectorAll<HTMLLIElement>('[data-plugin-group="bundles"] li[data-plugin-package]')) {
        if (candidate.getAttribute('data-plugin-package') === pkg) {
          matchedCard = candidate
          break
        }
      }
      performMove(pkg, target, matchedCard)
    }

    element.addEventListener('dragover', onDragOver)
    element.addEventListener('dragleave', onDragLeave)
    element.addEventListener('drop', onDrop)
    return () => {
      element.removeEventListener('dragover', onDragOver)
      element.removeEventListener('dragleave', onDragLeave)
      element.removeEventListener('drop', onDrop)
    }
  }

  function attachCard(card: HTMLLIElement, packageName: string): AttachedCard | null {
    const cardEnd = findCardEnd(card)
    if (!cardEnd) return null

    const button = doc.createElement('button')
    button.type = 'button'
    button.setAttribute('data-dsh-sm-move-btn', 'true')
    button.setAttribute('data-dsh-sm-injected', 'true')

    const stopBubble = (event: Event): void => {
      event.stopPropagation()
    }

    const onClick = (event: MouseEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      const nextTarget: GroupTarget = store.has(packageName) ? 'installed' : 'self-maintained'
      performMove(packageName, nextTarget, card)
    }

    button.addEventListener('pointerdown', stopBubble)
    button.addEventListener('mousedown', stopBubble)
    button.addEventListener('click', onClick)

    // Prepend before the native EnableSwitch inside .cardEnd so the switch stays on the far right.
    cardEnd.insertBefore(button, cardEnd.firstChild)

    // Drag-and-drop support on the card itself.
    card.setAttribute('draggable', 'true')

    const onDragStart = (event: DragEvent): void => {
      if (isInteractiveDragOrigin(event.target)) {
        event.preventDefault()
        return
      }
      draggingPackage = packageName
      card.setAttribute('data-dsh-sm-dragging', 'true')
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData(DRAG_MIME, packageName)
        event.dataTransfer.setData('text/plain', packageName)
      }
    }

    const onDragEnd = (): void => {
      draggingPackage = null
      card.removeAttribute('data-dsh-sm-dragging')
      clearDropHighlight()
    }

    const detachDrop = attachDropZone(card, () => (store.has(packageName) ? 'self-maintained' : 'installed'))

    card.addEventListener('dragstart', onDragStart)
    card.addEventListener('dragend', onDragEnd)

    return {
      button,
      cleanup() {
        button.removeEventListener('pointerdown', stopBubble)
        button.removeEventListener('mousedown', stopBubble)
        button.removeEventListener('click', onClick)
        button.remove()
        card.removeEventListener('dragstart', onDragStart)
        card.removeEventListener('dragend', onDragEnd)
        detachDrop()
        card.removeAttribute('draggable')
        card.removeAttribute('data-dsh-sm-group')
        card.removeAttribute('data-dsh-sm-dragging')
        card.removeAttribute('data-dsh-sm-just-moved')
        card.removeAttribute('data-dsh-sm-drop-active')
      },
    }
  }

  function updateCardUi(card: HTMLLIElement, attached: AttachedCard, packageName: string, messages: LocaleMessages): void {
    const isSelf = store.has(packageName)
    const groupValue: GroupTarget = isSelf ? 'self-maintained' : 'installed'
    if (card.getAttribute('data-dsh-sm-group') !== groupValue) {
      card.setAttribute('data-dsh-sm-group', groupValue)
    }
    const label = isSelf ? messages.moveToInstalled : messages.moveToSelfMaintained
    const displayName = readCardDisplayName(card, packageName)
    const aria = formatMessage(
      isSelf ? messages.moveToInstalledAria : messages.moveToSelfMaintainedAria,
      { name: displayName },
    )
    const targetMode = isSelf ? 'installed' : 'self-maintained'
    if (attached.button.getAttribute('data-dsh-sm-target') !== targetMode || attached.button.getAttribute('aria-label') !== aria) {
      attached.button.setAttribute('data-dsh-sm-target', targetMode)
      attached.button.setAttribute('aria-label', aria)
      attached.button.title = aria
      attached.button.innerHTML = `${isSelf ? ICON_TO_INSTALLED : ICON_TO_SELF}<span class="dsh-sm-move-label"></span>`
      const labelEl = attached.button.querySelector('.dsh-sm-move-label')
      if (labelEl) labelEl.textContent = label
    }
  }

  function attachSection(section: HTMLElement, list: HTMLUListElement): AttachedSection {
    section.setAttribute('data-dsh-sm-enhanced', 'true')
    list.setAttribute('data-dsh-sm-list', 'true')

    const groupHead = section.firstElementChild instanceof HTMLElement && section.firstElementChild !== list
      ? section.firstElementChild
      : null

    let installedCountBadge: HTMLSpanElement | null = null
    if (groupHead) {
      installedCountBadge = doc.createElement('span')
      installedCountBadge.className = 'dsh-sm-group-count'
      installedCountBadge.setAttribute('data-dsh-sm-injected', 'true')
      installedCountBadge.setAttribute('data-dsh-sm-count', 'installed')
      groupHead.appendChild(installedCountBadge)
    }

    const emptyInstalled = doc.createElement('li')
    emptyInstalled.setAttribute('data-dsh-sm-injected', 'true')
    emptyInstalled.setAttribute('data-dsh-sm-role', 'empty-installed')
    emptyInstalled.setAttribute('role', 'note')

    const selfHeader = doc.createElement('li')
    selfHeader.setAttribute('data-dsh-sm-injected', 'true')
    selfHeader.setAttribute('data-dsh-sm-role', 'self-header')
    selfHeader.setAttribute('data-plugin-group', 'self-maintained')

    const selfTitle = doc.createElement('h3')
    selfTitle.className = 'dsh-sm-group-title'
    const selfCountBadge = doc.createElement('span')
    selfCountBadge.className = 'dsh-sm-group-count'
    selfCountBadge.setAttribute('data-dsh-sm-count', 'self-maintained')
    selfHeader.appendChild(selfTitle)
    selfHeader.appendChild(selfCountBadge)

    const emptySelf = doc.createElement('li')
    emptySelf.setAttribute('data-dsh-sm-injected', 'true')
    emptySelf.setAttribute('data-dsh-sm-role', 'empty-self')
    emptySelf.setAttribute('role', 'note')

    list.appendChild(emptyInstalled)
    list.appendChild(selfHeader)
    list.appendChild(emptySelf)

    const detachDrops: Array<() => void> = [
      attachDropZone(emptyInstalled, () => 'installed'),
      attachDropZone(selfHeader, () => 'self-maintained'),
      attachDropZone(emptySelf, () => 'self-maintained'),
    ]
    if (groupHead) {
      detachDrops.push(attachDropZone(groupHead, () => 'installed'))
    }

    return {
      section,
      groupHead,
      installedCountBadge,
      list,
      emptyInstalled,
      selfHeader,
      selfTitle,
      selfCountBadge,
      emptySelf,
      cards: new Map(),
      cleanupSection() {
        for (const fn of detachDrops) fn()
        installedCountBadge?.remove()
        emptyInstalled.remove()
        selfHeader.remove()
        emptySelf.remove()
        groupHead?.removeAttribute('data-dsh-sm-drop-active')
        section.removeAttribute('data-dsh-sm-enhanced')
        list.removeAttribute('data-dsh-sm-list')
      },
    }
  }

  function teardownSection(attached: AttachedSection): void {
    for (const cardEntry of attached.cards.values()) {
      cardEntry.cleanup()
    }
    attached.cards.clear()
    attached.cleanupSection()
  }

  function syncNow(): void {
    if (disposed || syncing) return
    syncing = true
    try {
      const messages = getMessages()
      const liveSections = new Set<HTMLElement>()
      const candidates = doc.querySelectorAll<HTMLElement>('[data-plugin-panel] [data-plugin-group="bundles"]')

      for (const section of candidates) {
        const list = section.querySelector<HTMLUListElement>(':scope > ul')
        if (!list) continue
        liveSections.add(section)

        let entry = sections.get(section)
        if (entry && entry.list !== list) {
          teardownSection(entry)
          sections.delete(section)
          entry = undefined
        }
        if (!entry) {
          entry = attachSection(section, list)
          sections.set(section, entry)
        }

        // Re-ensure our 3 injected sibling items remain connected inside `list`.
        if (entry.emptyInstalled.parentElement !== list) list.appendChild(entry.emptyInstalled)
        if (entry.selfHeader.parentElement !== list) list.appendChild(entry.selfHeader)
        if (entry.emptySelf.parentElement !== list) list.appendChild(entry.emptySelf)

        const liveCards = new Set<HTMLLIElement>()
        let installedCount = 0
        let selfCount = 0

        for (const child of Array.from(list.children)) {
          if (!(child instanceof HTMLLIElement)) continue
          const packageName = child.getAttribute('data-plugin-package')
          if (!packageName) continue
          liveCards.add(child)

          let cardEntry = entry.cards.get(child)
          // If React re-rendered cardEnd or button was detached, re-attach cleanly.
          if (cardEntry && !cardEntry.button.isConnected) {
            cardEntry.cleanup()
            entry.cards.delete(child)
            cardEntry = undefined
          }
          if (!cardEntry) {
            const created = attachCard(child, packageName)
            if (created) {
              entry.cards.set(child, created)
              cardEntry = created
            }
          }
          if (cardEntry) {
            updateCardUi(child, cardEntry, packageName, messages)
          } else {
            child.setAttribute('data-dsh-sm-group', store.has(packageName) ? 'self-maintained' : 'installed')
          }

          if (store.has(packageName)) selfCount += 1
          else installedCount += 1
        }

        for (const [card, cardEntry] of [...entry.cards.entries()]) {
          if (!liveCards.has(card)) {
            cardEntry.cleanup()
            entry.cards.delete(card)
          }
        }

        setTextIfChanged(entry.selfTitle, messages.groupTitle)
        setTextIfChanged(entry.selfCountBadge, String(selfCount))
        setTextIfChanged(entry.installedCountBadge, String(installedCount))
        setTextIfChanged(entry.emptyInstalled, messages.emptyInstalled)
        setHiddenIfChanged(entry.emptyInstalled, installedCount > 0)
        setTextIfChanged(entry.emptySelf, messages.emptySelfMaintained)
        setHiddenIfChanged(entry.emptySelf, selfCount > 0)
      }

      // Clean up tracking for unmounted sections.
      for (const [section, entry] of [...sections.entries()]) {
        if (!liveSections.has(section) || !section.isConnected) {
          teardownSection(entry)
          sections.delete(section)
        }
      }
    } finally {
      // Discard any MutationRecords produced by our own DOM updates before re-enabling observer triggers.
      observer?.takeRecords()
      syncing = false
    }
  }

  function clearScheduled(): void {
    scheduled = false
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer)
      pendingTimer = null
    }
  }

  function scheduleSync(): void {
    if (disposed || syncing || scheduled) return
    scheduled = true
    pendingTimer = setTimeout(() => {
      scheduled = false
      pendingTimer = null
      syncNow()
    }, 0)
  }

  const unsubscribeStore = store.subscribe(() => {
    // Store updates come from explicit user actions or Host sync: apply synchronously for zero-latency UI response.
    clearScheduled()
    syncNow()
  })

  if (typeof MutationObserver !== 'undefined' && doc.body) {
    observer = new MutationObserver((records) => {
      if (disposed || syncing) return
      if (!records.some(isRelevantMutation)) return
      scheduleSync()
    })
    observer.observe(doc.body, { childList: true, subtree: true })
  }

  syncNow()

  return {
    sync: syncNow,
    dispose() {
      disposed = true
      clearScheduled()
      unsubscribeStore()
      observer?.disconnect()
      observer = null
      clearDropHighlight()
      for (const timer of moveTimers.values()) clearTimeout(timer)
      moveTimers.clear()
      for (const entry of sections.values()) {
        teardownSection(entry)
      }
      sections.clear()
    },
  }
}
