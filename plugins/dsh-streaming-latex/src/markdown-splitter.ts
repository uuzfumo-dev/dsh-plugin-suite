/**
 * Incremental block splitter and outside-code LaTeX completion detector for
 * streaming Markdown.
 *
 * Splits an append-only streaming Markdown string into stable frozen top-level
 * segments plus an active trailing segment so completed paragraphs and display
 * equations render once via KaTeX without re-parsing the entire message on
 * every token, while keeping unclosed code fences on DSH's native streaming
 * incremental highlighter and never splitting inside open fences, open display
 * math (`$$...$$` / `\[...\]`), lists, or blockquotes.
 */

export interface StreamingSegment {
  /** Character start offset in the full source; stable when a tail segment freezes. */
  readonly key: number
  /** Exact Markdown slice for this segment. */
  readonly text: string
  /** True when this segment ends inside an unclosed fenced code block. */
  readonly isOpenFence: boolean
  /** True for the final active segment. */
  readonly isTail: boolean
  /** True when this segment contains at least one potentially completed non-code LaTeX formula. */
  readonly hasCompletedMath: boolean
}

interface LineSpan {
  readonly start: number
  readonly contentEnd: number
  readonly end: number
  readonly raw: string
}

type BlockKind = 'none' | 'list-ul' | 'list-ol' | 'blockquote' | 'other'

interface OpenFence {
  readonly marker: '`' | '~'
  readonly length: number
  readonly startOffset: number
}

interface OpenDisplayMath {
  readonly kind: '$$' | '\\['
}

function splitLines(text: string): LineSpan[] {
  const lines: LineSpan[] = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    if (ch === 10 /* \n */) {
      lines.push({ start, contentEnd: i, end: i + 1, raw: text.slice(start, i) })
      start = i + 1
    } else if (ch === 13 /* \r */) {
      const nextIsLf = text.charCodeAt(i + 1) === 10
      const end = nextIsLf ? i + 2 : i + 1
      lines.push({ start, contentEnd: i, end, raw: text.slice(start, i) })
      if (nextIsLf) i++
      start = end
    }
  }
  if (start < text.length) {
    lines.push({ start, contentEnd: text.length, end: text.length, raw: text.slice(start) })
  }
  return lines
}

function isBlankLine(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i)
    if (ch !== 32 && ch !== 9) return false
  }
  return true
}

function countLeadingSpaces(raw: string): number {
  let spaces = 0
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i)
    if (ch === 32) spaces++
    else if (ch === 9) spaces += 4
    else break
  }
  return spaces
}

function parseOpeningFence(raw: string): { marker: '`' | '~'; length: number } | null {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(raw)
  if (match === null) return null
  const run = match[1] as string
  const info = match[2] as string
  const marker = run[0] as '`' | '~'
  // CommonMark: backtick fence info strings cannot contain backticks.
  if (marker === '`' && info.includes('`')) return null
  return { marker, length: run.length }
}

function isClosingFence(raw: string, marker: '`' | '~', minLength: number): boolean {
  let i = 0
  while (i < raw.length && i < 3 && raw.charCodeAt(i) === 32) i++
  let run = 0
  while (i + run < raw.length && raw[i + run] === marker) run++
  if (run < minLength) return false
  for (let j = i + run; j < raw.length; j++) {
    const ch = raw.charCodeAt(j)
    if (ch !== 32 && ch !== 9) return false
  }
  return true
}

function isOnlySpacesAndTabs(raw: string, from: number): boolean {
  for (let i = from; i < raw.length; i++) {
    const ch = raw.charCodeAt(i)
    if (ch !== 32 && ch !== 9) return false
  }
  return true
}

/** Whether `raw` (starting at `from`) contains an unescaped closing `$$` followed only by trailing whitespace. */
function closesDoubleDollarOnLine(raw: string, from: number): boolean {
  for (let i = from; i < raw.length; i++) {
    const ch = raw.charCodeAt(i)
    if (ch === 92 /* \ */) {
      i++ // skip escaped char
      continue
    }
    if (ch === 36 /* $ */) {
      let end = i + 1
      while (end < raw.length && raw.charCodeAt(end) === 36) end++
      if (end - i === 2 && isOnlySpacesAndTabs(raw, end)) return true
      i = end - 1
    }
  }
  return false
}

/** Whether `raw` (starting at `from`) contains an unescaped closing `\]` followed only by trailing whitespace. */
function closesBracketMathOnLine(raw: string, from: number): boolean {
  for (let i = from; i < raw.length; i++) {
    const ch = raw.charCodeAt(i)
    if (ch === 92 /* \ */) {
      const next = raw.charCodeAt(i + 1)
      if (next === 93 /* ] */ && isOnlySpacesAndTabs(raw, i + 2)) return true
      i++ // skip escaped char (including `\\` or `\[`)
    }
  }
  return false
}

/** Strip optional container prefixes (blockquote markers / list bullet) to detect display math openers. */
function stripContainerPrefix(raw: string): string {
  let rest = raw.replace(/^ {0,3}/, '')
  while (rest.startsWith('>')) {
    rest = rest.slice(1).replace(/^[ \t]?/, '').replace(/^ {0,3}/, '')
  }
  const listMatch = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/.exec(rest)
  if (listMatch !== null) {
    rest = rest.slice(listMatch[0].length)
  }
  return rest
}

/** Detect an unclosed multi-line display math opener on `raw`. */
function parseUnclosedDisplayMathOpener(raw: string): OpenDisplayMath | null {
  const rest = stripContainerPrefix(raw)
  if (rest.startsWith('$$') && rest.charCodeAt(2) !== 36 /* not $$$ */) {
    if (!closesDoubleDollarOnLine(rest, 2)) {
      return { kind: '$$' }
    }
  } else if (rest.startsWith('\\[')) {
    if (!closesBracketMathOnLine(rest, 2)) {
      return { kind: '\\[' }
    }
  }
  return null
}

function classifyLine(raw: string): BlockKind {
  if (/^ {0,3}>/.test(raw)) return 'blockquote'
  if (/^ {0,3}[-*+][ \t]/.test(raw)) return 'list-ul'
  if (/^ {0,3}\d{1,9}[.)][ \t]/.test(raw)) return 'list-ol'
  return 'other'
}

function isContinuationAfterBlank(prevKind: BlockKind, raw: string, isTopLevelFence: boolean): boolean {
  const indent = countLeadingSpaces(raw)
  if (prevKind === 'list-ul') {
    if (indent >= 2) return true
    return /^ {0,3}[-*+][ \t]/.test(raw)
  }
  if (prevKind === 'list-ol') {
    if (indent >= 2) return true
    return /^ {0,3}\d{1,9}[.)][ \t]/.test(raw)
  }
  if (prevKind === 'blockquote') {
    return /^ {0,3}>/.test(raw)
  }
  // Indented lines (4+ spaces or tab) can be indented code blocks or continuations; keep safe.
  if (!isTopLevelFence && indent >= 4) return true
  return false
}

function isAsciiAlphanumeric(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

/** Matches DSH's `barsSingleDollar` rule in `math.ts`. */
function barsSingleDollar(code: number): boolean {
  return isAsciiAlphanumeric(code) || code === 96 /* ` */ || code === 92 /* \ */
}

function isWhitespaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 160
}

/**
 * Fast outside-code detector for potentially completed LaTeX formulas.
 *
 * Skips fenced code blocks (including ` ```math `) and inline code spans so
 * code blocks never leave DSH's native streaming path unnecessarily, and checks
 * for at least one closed `$...$`, `$$...$$`, `\(...\)`, or `\[...\]` pair
 * containing non-whitespace content.
 */
export function hasPotentialCompletedMath(text: string): boolean {
  if (!text.includes('$') && !text.includes('\\(') && !text.includes('\\[')) {
    return false
  }

  let openSingleDollar = -1 // index after `$`, or -1
  let singleDollarHasContent = false
  let openDoubleDollar = -1
  let doubleDollarHasContent = false
  let openParen = -1
  let parenHasContent = false
  let openBracket = -1
  let bracketHasContent = false

  let i = 0
  let atLineStart = true
  let inFenceMarker: '`' | '~' | null = null
  let inFenceLength = 0

  while (i < text.length) {
    // Handle fenced code blocks at line start
    if (atLineStart) {
      let lineEnd = i
      while (lineEnd < text.length && text.charCodeAt(lineEnd) !== 10 && text.charCodeAt(lineEnd) !== 13) {
        lineEnd++
      }
      const lineRaw = text.slice(i, lineEnd)

      if (inFenceMarker !== null) {
        if (isClosingFence(lineRaw, inFenceMarker, inFenceLength)) {
          inFenceMarker = null
          inFenceLength = 0
        }
        i = lineEnd
        if (text.charCodeAt(i) === 13 && text.charCodeAt(i + 1) === 10) i += 2
        else if (i < text.length) i++
        atLineStart = true
        continue
      }

      const fenceOpen = parseOpeningFence(lineRaw)
      if (fenceOpen !== null) {
        inFenceMarker = fenceOpen.marker
        inFenceLength = fenceOpen.length
        // Reset inline openers that cannot cross into a fenced code block.
        openSingleDollar = -1
        singleDollarHasContent = false
        openParen = -1
        parenHasContent = false
        i = lineEnd
        if (text.charCodeAt(i) === 13 && text.charCodeAt(i + 1) === 10) i += 2
        else if (i < text.length) i++
        atLineStart = true
        continue
      }

      // Blank line resets inline openers (single `$` and `\(...\)` do not cross blank lines)
      if (isBlankLine(lineRaw)) {
        openSingleDollar = -1
        singleDollarHasContent = false
        openParen = -1
        parenHasContent = false
        i = lineEnd
        if (text.charCodeAt(i) === 13 && text.charCodeAt(i + 1) === 10) i += 2
        else if (i < text.length) i++
        atLineStart = true
        continue
      }
    }

    const ch = text.charCodeAt(i)
    if (ch === 10 || ch === 13) {
      if (ch === 13 && text.charCodeAt(i + 1) === 10) i += 2
      else i++
      atLineStart = true
      continue
    }
    atLineStart = false

    // Skip inline code spans ONLY when not already inside a math formula
    // (DSH math.ts treats backticks inside math as TeX, not inline code).
    if (
      ch === 96 /* ` */
      && openSingleDollar === -1
      && openDoubleDollar === -1
      && openParen === -1
      && openBracket === -1
    ) {
      let run = 1
      while (i + run < text.length && text.charCodeAt(i + run) === 96) run++
      let search = i + run
      let found = -1
      while (search < text.length) {
        if (text.charCodeAt(search) === 96) {
          let closeRun = 1
          while (search + closeRun < text.length && text.charCodeAt(search + closeRun) === 96) closeRun++
          if (closeRun === run) {
            found = search + closeRun
            break
          }
          search += closeRun
          continue
        }
        search++
      }
      if (found !== -1) {
        i = found
        continue
      }
      i += run
      continue
    }

    if (ch === 92 /* \ */) {
      const next = text.charCodeAt(i + 1)
      if (next === 40 /* ( */) {
        if (openDoubleDollar === -1 && openBracket === -1 && openSingleDollar === -1) {
          openParen = i + 2
          parenHasContent = false
        }
        i += 2
        continue
      }
      if (next === 41 /* ) */) {
        if (openParen !== -1 && parenHasContent) return true
        openParen = -1
        parenHasContent = false
        i += 2
        continue
      }
      if (next === 91 /* [ */) {
        if (openDoubleDollar === -1 && openSingleDollar === -1 && openParen === -1) {
          openBracket = i + 2
          bracketHasContent = false
        }
        i += 2
        continue
      }
      if (next === 93 /* ] */) {
        if (openBracket !== -1 && bracketHasContent) return true
        openBracket = -1
        bracketHasContent = false
        i += 2
        continue
      }
      // Escaped character counts as formula content if inside a formula
      if (openSingleDollar !== -1) singleDollarHasContent = true
      if (openDoubleDollar !== -1) doubleDollarHasContent = true
      if (openParen !== -1) parenHasContent = true
      if (openBracket !== -1) bracketHasContent = true
      i += next === 10 || next === 13 || Number.isNaN(next) ? 1 : 2
      continue
    }

    if (ch === 36 /* $ */) {
      let end = i + 1
      while (end < text.length && text.charCodeAt(end) === 36) end++
      const run = end - i

      if (run === 2) {
        if (openDoubleDollar !== -1) {
          if (doubleDollarHasContent) return true
          openDoubleDollar = -1
          doubleDollarHasContent = false
        } else if (openSingleDollar !== -1) {
          // Longer dollar run aborts single-dollar attempt, and may itself open $$
          openSingleDollar = -1
          singleDollarHasContent = false
          openDoubleDollar = end
          doubleDollarHasContent = false
        } else if (openParen === -1 && openBracket === -1) {
          openDoubleDollar = end
          doubleDollarHasContent = false
        }
      } else if (run === 1) {
        if (openDoubleDollar !== -1) {
          doubleDollarHasContent = true
        } else if (openParen !== -1) {
          parenHasContent = true
        } else if (openBracket !== -1) {
          bracketHasContent = true
        } else if (openSingleDollar !== -1) {
          const after = text.charCodeAt(end)
          const afterBlocked = !Number.isNaN(after) && barsSingleDollar(after)
          if (singleDollarHasContent && !afterBlocked) return true
          // Failed to close the earlier `$` (e.g. `$5, so $x$`): allow this `$`
          // to start a new candidate if its left neighbor does not bar it.
          const before = i > 0 ? text.charCodeAt(i - 1) : Number.NaN
          if (Number.isNaN(before) || !barsSingleDollar(before)) {
            openSingleDollar = end
            singleDollarHasContent = false
          } else {
            openSingleDollar = -1
            singleDollarHasContent = false
          }
        } else {
          const before = i > 0 ? text.charCodeAt(i - 1) : Number.NaN
          if (Number.isNaN(before) || !barsSingleDollar(before)) {
            openSingleDollar = end
            singleDollarHasContent = false
          }
        }
      } else {
        // 3+ dollars abort any open dollar attempt
        openSingleDollar = -1
        singleDollarHasContent = false
        openDoubleDollar = -1
        doubleDollarHasContent = false
      }

      i = end
      continue
    }

    if (!isWhitespaceCode(ch)) {
      if (openSingleDollar !== -1) singleDollarHasContent = true
      if (openDoubleDollar !== -1) doubleDollarHasContent = true
      if (openParen !== -1) parenHasContent = true
      if (openBracket !== -1) bracketHasContent = true
    }

    i++
  }

  return false
}

/**
 * Split a streaming Markdown document into stable frozen prefix segments and
 * one trailing active segment.
 */
export function splitStreamingMarkdown(text: string): StreamingSegment[] {
  if (text.trim() === '') return []

  const lines = splitLines(text)
  const rawSegments: Array<{ key: number; text: string; isOpenFence: boolean }> = []

  let fence: OpenFence | null = null
  let displayMath: OpenDisplayMath | null = null
  let blockStart = -1
  let lastContentEnd = -1
  let blockKind: BlockKind = 'none'
  let seenBlank = false

  for (const line of lines) {
    if (fence !== null) {
      if (isClosingFence(line.raw, fence.marker, fence.length)) {
        fence = null
      }
      lastContentEnd = line.contentEnd
      continue
    }

    if (displayMath !== null) {
      const closed = displayMath.kind === '$$'
        ? closesDoubleDollarOnLine(line.raw, 0)
        : closesBracketMathOnLine(line.raw, 0)
      if (closed) {
        displayMath = null
      }
      lastContentEnd = line.contentEnd
      continue
    }

    if (isBlankLine(line.raw)) {
      if (blockStart !== -1) seenBlank = true
      continue
    }

    const fenceOpener = parseOpeningFence(line.raw)
    const isTopLevelFence = fenceOpener !== null && countLeadingSpaces(line.raw) <= 3

    if (blockStart === -1) {
      blockStart = line.start
      blockKind = classifyLine(line.raw)
    } else if (seenBlank) {
      if (!isContinuationAfterBlank(blockKind, line.raw, isTopLevelFence)) {
        rawSegments.push({
          key: blockStart,
          text: text.slice(blockStart, lastContentEnd),
          isOpenFence: false,
        })
        blockStart = line.start
        blockKind = classifyLine(line.raw)
      }
      seenBlank = false
    } else if (isTopLevelFence && blockKind === 'other') {
      // A top-level code fence can interrupt a paragraph in CommonMark; splitting
      // before it lets completed formulas in the preceding paragraph render while
      // the fence streams incrementally.
      rawSegments.push({
        key: blockStart,
        text: text.slice(blockStart, lastContentEnd),
        isOpenFence: false,
      })
      blockStart = line.start
      blockKind = 'other'
    }

    if (fenceOpener !== null) {
      fence = { ...fenceOpener, startOffset: line.start }
      lastContentEnd = line.contentEnd
      continue
    }

    const mathOpener = parseUnclosedDisplayMathOpener(line.raw)
    if (mathOpener !== null) {
      displayMath = mathOpener
    }
    lastContentEnd = line.contentEnd
  }

  if (blockStart !== -1) {
    if (fence !== null) {
      rawSegments.push({
        key: blockStart,
        text: text.slice(blockStart),
        isOpenFence: true,
      })
    } else {
      rawSegments.push({
        key: blockStart,
        text: text.slice(blockStart, lastContentEnd),
        isOpenFence: false,
      })
    }
  }

  const lastIndex = rawSegments.length - 1
  return rawSegments.map((seg, index) => ({
    key: seg.key,
    text: seg.text,
    isOpenFence: seg.isOpenFence,
    isTail: index === lastIndex,
    hasCompletedMath: !seg.isOpenFence && hasPotentialCompletedMath(seg.text),
  }))
}
