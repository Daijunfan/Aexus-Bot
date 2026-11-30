import { memo, useLayoutEffect, useRef, useState } from 'react'

type Props = {
  text: string
  streaming?: boolean
  onImageClick?: (src: string, alt: string) => void
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard?.writeText(code).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 1400)
  }
  return (
    <div className="chats-code-block">
      <div className="chats-code-header">
        <span className="chats-code-lang">{lang || 'code'}</span>
        <button
          type="button"
          className="code-copy-btn"
          data-copy-code="true"
          onClick={copy}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>
        <code className={lang ? `language-${lang}` : undefined}>{code}</code>
      </pre>
    </div>
  )
}

function renderInline(
  line: string,
  keyPrefix: string,
  onImageClick?: (src: string, alt: string) => void,
): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  const pattern =
    /(!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*)/g
  let last = 0
  let match: RegExpExecArray | null
  let idx = 0
  while ((match = pattern.exec(line)) !== null) {
    if (match.index > last) {
      nodes.push(line.slice(last, match.index))
    }
    const key = `${keyPrefix}-${idx++}`
    if (match[1].startsWith('![')) {
      const alt = match[2] || 'image'
      const src = match[3]
      nodes.push(
        <img
          key={key}
          src={src}
          alt={alt}
          className="chats-inline-img"
          data-chats-image-preview="true"
          onClick={() => onImageClick?.(src, alt)}
        />,
      )
    } else if (match[4] && match[5]) {
      nodes.push(
        <a key={key} href={match[5]} target="_blank" rel="noopener noreferrer">
          {match[4]}
        </a>,
      )
    } else if (match[6] !== undefined) {
      nodes.push(<code key={key} className="chats-inline-code">{match[6]}</code>)
    } else if (match[7] !== undefined) {
      nodes.push(<strong key={key}>{match[7]}</strong>)
    } else if (match[8] !== undefined) {
      nodes.push(<em key={key}>{match[8]}</em>)
    }
    last = match.index + match[0].length
  }
  if (last < line.length) {
    nodes.push(line.slice(last))
  }
  return nodes
}

function renderTail(text: string, blockStart: number, onImageClick?: Props['onImageClick']) {
  const lines = text.split('\n')
  const blocks: React.ReactNode[] = []
  let i = 0
  let blockIdx = blockStart
  let stableLine = 0
  let stableBlocks = 0

  while (i < lines.length) {
    const line = lines[i]

    // Fenced code block
    const fence = /^(`{3,})[^\S\n]*([^\s`]*)[^\n]*$/.exec(line)
    if (fence) {
      const closingFence = new RegExp('^`{' + fence[1].length + ',}\\s*$')
      const codeLines: string[] = []
      i++
      while (i < lines.length && !closingFence.test(lines[i])) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      blocks.push(<CodeBlock key={`b-${blockIdx++}`} lang={fence[2]} code={codeLines.join('\n')} />)
      continue
    }

    // Markdown table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1])
    ) {
      const parseRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim())
      const headers = parseRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(parseRow(lines[i]))
        i++
      }
      blocks.push(
        <div key={`b-${blockIdx++}`} className="chats-table-wrap">
          <table>
            <thead>
              <tr>
                {headers.map((h, ci) => (
                  <th key={ci}>{renderInline(h, `th-${blockIdx}-${ci}`, onImageClick)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td key={ci}>{renderInline(r[ci] ?? '', `td-${blockIdx}-${ri}-${ci}`, onImageClick)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      )
      continue
    }

    // Heading
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    if (heading) {
      const level = heading[1].length
      const content = renderInline(heading[2], `h-${blockIdx}`, onImageClick)
      const Tag = (`h${Math.min(level, 6)}`) as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
      blocks.push(<Tag key={`b-${blockIdx++}`}>{content}</Tag>)
      i++
      continue
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''))
        i++
      }
      blocks.push(
        <ul key={`b-${blockIdx++}`}>
          {items.map((item, li) => (
            <li key={li}>{renderInline(item, `ul-${blockIdx}-${li}`, onImageClick)}</li>
          ))}
        </ul>,
      )
      continue
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''))
        i++
      }
      blocks.push(
        <ol key={`b-${blockIdx++}`}>
          {items.map((item, li) => (
            <li key={li}>{renderInline(item, `ol-${blockIdx}-${li}`, onImageClick)}</li>
          ))}
        </ol>,
      )
      continue
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''))
        i++
      }
      blocks.push(
        <blockquote key={`b-${blockIdx++}`}>
          {renderInline(quoteLines.join(' '), `bq-${blockIdx}`, onImageClick)}
        </blockquote>,
      )
      continue
    }

    if (line.trim() === '') {
      // A completed blank line separates Markdown blocks. A trailing newline
      // alone may become the next line of the current block on the next chunk.
      if (i + 1 < lines.length) {
        stableLine = i + 1
        stableBlocks = blocks.length
      }
      i++
      continue
    }

    // Paragraph
    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^```/.test(lines[i]) &&
      !/^#{1,6}\s+(.+)$/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i])
    ) {
      paraLines.push(lines[i])
      i++
    }
    blocks.push(
      <p key={`b-${blockIdx++}`}>
        {renderInline(paraLines.join('\n'), `p-${blockIdx}`, onImageClick)}
      </p>,
    )
  }

  return { blocks, stableBlocks, stableLength: lines.slice(0, stableLine).reduce((length, line) => length + line.length + 1, 0) }
}

export const WebAiMarkdown = memo(function WebAiMarkdown({ text, streaming, onImageClick }: Props) {
  const committed = useRef<{ prefix: string; blocks: React.ReactNode[]; onImageClick: Props['onImageClick'] }>(null)
  const source = text.replace(/\r\n/g, '\n')
  const cached = committed.current
  const prefix = cached?.onImageClick === onImageClick && source.startsWith(cached?.prefix ?? '') ? cached : null
  const offset = prefix?.prefix.length ?? 0
  const tail = renderTail(source.slice(offset), prefix?.blocks.length ?? 0, onImageClick)
  useLayoutEffect(() => {
    if (!streaming) committed.current = null
    else if (tail.stableLength || !prefix) committed.current = {
      prefix: source.slice(0, offset + tail.stableLength),
      blocks: [...(prefix?.blocks ?? []), ...tail.blocks.slice(0, tail.stableBlocks)],
      onImageClick,
    }
  })
  if (!source) return null
  return <div className="chats-markdown">{prefix?.blocks}{tail.blocks}</div>
})
