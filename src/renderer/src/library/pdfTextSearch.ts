import { sliceUtf16Safe } from './mindmapLayout'

export type TextNodeSlice = {
  node: Text
  startOffset: number
  endOffset: number
  matchIndex: number
}

type Segment = {
  node: Text
  span: HTMLElement
  fullStart: number
  fullEnd: number
  rawLength: number
}

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/

function needsVirtualSpace(prevChar: string, nextChar: string): boolean {
  if (!prevChar || !nextChar) return false
  if (/\s/.test(prevChar) || /\s/.test(nextChar)) return false
  // Do not inject synthetic spaces between CJK characters or hyphenated word continuations.
  if (CJK_CHAR_RE.test(prevChar) || CJK_CHAR_RE.test(nextChar)) return false
  if (prevChar === '-' || prevChar === '/' || nextChar === '/' || /^[.,;:!?)\]}'"]$/.test(nextChar)) {
    return false
  }
  return true
}

/**
 * Restore any previously inserted `<mark class="nsp-search-mark">` elements inside
 * a PDF.js `.textLayer` container back to clean, normalized Text nodes.
 */
export function clearPdfTextLayerSearchHighlights(layer: HTMLElement): void {
  const marks = layer.querySelectorAll('mark.nsp-search-mark')
  if (marks.length > 0) {
    const dirtyParents = new Set<Node>()
    for (const mark of marks) {
      const parent = mark.parentNode
      if (!parent) continue
      while (mark.firstChild) {
        parent.insertBefore(mark.firstChild, mark)
      }
      parent.removeChild(mark)
      dirtyParents.add(parent)
    }
    for (const parent of dirtyParents) {
      if (parent instanceof Element) parent.normalize()
    }
  }
  const legacySpans = layer.querySelectorAll<HTMLElement>('span.nsp-text-match')
  for (const span of legacySpans) span.classList.remove('nsp-text-match')
}

function collectTextSegments(layer: HTMLElement): { text: string; segments: Segment[] } {
  const spans = layer.querySelectorAll<HTMLElement>('span')
  const segments: Segment[] = []
  let combined = ''
  let lastSpan: HTMLElement | null = null
  let lastChar = ''

  for (const span of spans) {
    // Only visit leaf text nodes inside each span (skip nested wrappers if any).
    const walker = (layer.ownerDocument || document).createTreeWalker(span, NodeFilter.SHOW_TEXT)
    let textNode = walker.nextNode() as Text | null
    while (textNode) {
      const raw = textNode.nodeValue || ''
      if (raw.length > 0) {
        if (lastSpan && lastSpan !== span && needsVirtualSpace(lastChar, raw[0])) {
          combined += ' '
        }
        const fullStart = combined.length
        combined += raw
        const fullEnd = combined.length
        segments.push({ node: textNode, span, fullStart, fullEnd, rawLength: raw.length })
        lastChar = raw[raw.length - 1]
        lastSpan = span
      }
      textNode = walker.nextNode() as Text | null
    }
  }

  return { text: combined, segments }
}

/**
 * Compute exact per-Text-node slice ranges for every occurrence of `query` across
 * the concatenated `.textLayer` stream, supporting multi-span phrases and multiple
 * hits within the same span without highlighting entire unrelated lines.
 */
export function findCrossSpanSearchSlices(
  layer: HTMLElement,
  query: string,
): { matchCount: number; slices: TextNodeSlice[] } {
  const trimmed = query.trim()
  if (!trimmed) return { matchCount: 0, slices: [] }

  const { text, segments } = collectTextSegments(layer)
  if (!text || segments.length === 0) return { matchCount: 0, slices: [] }

  // Normalize internal whitespace runs in both haystack and needle while preserving
  // a 1-to-1 index map back to `text` so phrases split across newlines/extra spaces match cleanly.
  const normChars: string[] = []
  const normToOrig: number[] = []
  let prevSpace = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (/\s/.test(ch)) {
      if (!prevSpace && normChars.length > 0) {
        normChars.push(' ')
        normToOrig.push(i)
        prevSpace = true
      }
    } else {
      normChars.push(ch.toLowerCase())
      normToOrig.push(i)
      prevSpace = false
    }
  }
  const haystack = normChars.join('')
  const needle = trimmed.replace(/\s+/g, ' ').toLowerCase()
  if (!needle) return { matchCount: 0, slices: [] }

  const rawMatches: Array<{ start: number; end: number; matchIndex: number }> = []
  let cursor = 0
  let matchIndex = 0
  while (cursor <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, cursor)
    if (found < 0) break
    const origStart = normToOrig[found]
    const origEnd = normToOrig[found + needle.length - 1] + 1
    rawMatches.push({ start: origStart, end: origEnd, matchIndex })
    matchIndex += 1
    cursor = found + Math.max(1, needle.length)
  }

  if (rawMatches.length === 0) return { matchCount: 0, slices: [] }

  const slices: TextNodeSlice[] = []
  let segStartIdx = 0
  for (const match of rawMatches) {
    while (segStartIdx < segments.length && segments[segStartIdx].fullEnd <= match.start) {
      segStartIdx += 1
    }
    for (let i = segStartIdx; i < segments.length; i += 1) {
      const seg = segments[i]
      if (seg.fullStart >= match.end) break
      const localStart = Math.max(0, match.start - seg.fullStart)
      const localEnd = Math.min(seg.rawLength, match.end - seg.fullStart)
      if (localEnd > localStart) {
        slices.push({
          node: seg.node,
          startOffset: localStart,
          endOffset: localEnd,
          matchIndex: match.matchIndex,
        })
      }
    }
  }

  return { matchCount: rawMatches.length, slices }
}

/**
 * Highlight exact matched substrings inside a PDF.js `.textLayer` using inline
 * `<mark class="nsp-search-mark">` elements (supports phrases spanning multiple spans).
 */
export function applyPdfTextLayerSearchHighlights(layer: HTMLElement, query: string): number {
  clearPdfTextLayerSearchHighlights(layer)
  const trimmed = query.trim()
  if (!trimmed) return 0

  const { matchCount, slices } = findCrossSpanSearchSlices(layer, trimmed)
  if (slices.length === 0) return 0

  // Group slices per Text node and apply in descending offset order so splitting
  // never invalidates earlier offsets in the same Text node.
  const byNode = new Map<Text, TextNodeSlice[]>()
  for (const slice of slices) {
    const list = byNode.get(slice.node)
    if (list) list.push(slice)
    else byNode.set(slice.node, [slice])
  }

  const doc = layer.ownerDocument || document
  for (const [textNode, nodeSlices] of byNode.entries()) {
    nodeSlices.sort((a, b) => b.startOffset - a.startOffset)
    let currentNode: Text = textNode
    for (const slice of nodeSlices) {
      const len = currentNode.nodeValue?.length ?? 0
      const start = Math.max(0, Math.min(len, slice.startOffset))
      const end = Math.max(start, Math.min(len, slice.endOffset))
      if (end <= start) continue
      if (end < len) {
        currentNode.splitText(end)
      }
      const matchNode = start > 0 ? currentNode.splitText(start) : currentNode
      const mark = doc.createElement('mark')
      mark.className = 'nsp-search-mark'
      mark.dataset.searchMatchIdx = String(slice.matchIndex)
      const parent = matchNode.parentNode
      if (parent) {
        parent.insertBefore(mark, matchNode)
        mark.appendChild(matchNode)
      }
      // `currentNode` now holds the prefix before `start` for the next (earlier) slice!
    }
  }

  return matchCount
}

/** Remove any dynamic MindMap-to-PDF trace highlights (`<mark class="nsp-trace-mark">`). */
export function clearPdfTextLayerTraceHighlights(layer: HTMLElement): void {
  const marks = layer.querySelectorAll('mark.nsp-trace-mark')
  if (marks.length === 0) return
  const dirtyParents = new Set<Node>()
  for (const mark of marks) {
    const parent = mark.parentNode
    if (!parent) continue
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark)
    }
    parent.removeChild(mark)
    dirtyParents.add(parent)
  }
  for (const parent of dirtyParents) {
    if (parent instanceof Element) parent.normalize()
  }
}

function buildTraceCandidateQueries(rawQuote: string): string[] {
  const cleaned = rawQuote
    .replace(/^[“"'「『\s]+|[”"'」』\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length < 3) return []
  const candidates: string[] = [cleaned]
  if (cleaned.length > 72) {
    candidates.push(sliceUtf16Safe(cleaned, 72).trim())
  }
  const clauses = cleaned
    .split(/[。！？.!?;；\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6)
    .sort((a, b) => b.length - a.length)
  for (const clause of clauses.slice(0, 3)) {
    if (!candidates.includes(clause)) candidates.push(clause)
    if (clause.length > 48) {
      const head = sliceUtf16Safe(clause, 48).trim()
      if (!candidates.includes(head)) candidates.push(head)
    }
  }
  const words = cleaned.split(' ').filter((w) => w.length >= 3)
  if (words.length >= 4) {
    const phrase = words.slice(0, 5).join(' ')
    if (!candidates.includes(phrase)) candidates.push(phrase)
  }
  return candidates
}

/**
 * Dynamically locate and highlight the exact passage referenced by a MindMap branch
 * inside a rendered PDF.js `.textLayer`, returning the first `<mark>` element so the
 * viewport can smoothly center on that paragraph.
 */
export function applyPdfTextLayerTraceHighlight(layer: HTMLElement, quote: string): HTMLElement | null {
  clearPdfTextLayerTraceHighlights(layer)
  const candidates = buildTraceCandidateQueries(quote)
  if (candidates.length === 0) return null

  let winningSlices: TextNodeSlice[] = []
  for (const candidate of candidates) {
    const { slices } = findCrossSpanSearchSlices(layer, candidate)
    if (slices.length > 0) {
      // Only highlight the first occurrence on the page to keep the trace pinpoint clean.
      winningSlices = slices.filter((s) => s.matchIndex === 0)
      break
    }
  }
  if (winningSlices.length === 0) return null

  const byNode = new Map<Text, TextNodeSlice[]>()
  for (const slice of winningSlices) {
    const list = byNode.get(slice.node)
    if (list) list.push(slice)
    else byNode.set(slice.node, [slice])
  }

  const doc = layer.ownerDocument || document
  const insertedMarks: HTMLElement[] = []
  for (const [textNode, nodeSlices] of byNode.entries()) {
    nodeSlices.sort((a, b) => b.startOffset - a.startOffset)
    let currentNode: Text = textNode
    for (const slice of nodeSlices) {
      const len = currentNode.nodeValue?.length ?? 0
      const start = Math.max(0, Math.min(len, slice.startOffset))
      const end = Math.max(start, Math.min(len, slice.endOffset))
      if (end <= start) continue
      if (end < len) currentNode.splitText(end)
      const matchNode = start > 0 ? currentNode.splitText(start) : currentNode
      const mark = doc.createElement('mark')
      mark.className = 'nsp-trace-mark'
      mark.dataset.traceHighlight = 'true'
      const parent = matchNode.parentNode
      if (parent) {
        parent.insertBefore(mark, matchNode)
        mark.appendChild(matchNode)
        insertedMarks.push(mark)
      }
    }
  }
  return insertedMarks[0] ?? null
}
