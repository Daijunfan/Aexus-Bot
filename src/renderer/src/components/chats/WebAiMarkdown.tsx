import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../api'
import { useI18n } from '../../i18n'
import { Icon } from '../Icon'
import { MathFormula } from '../../chat/MathFormula'
import {
  getCachedImageBlobUrl,
  invalidateCachedImageBlob,
  isImagePredecoded,
  loadStoredImageBlobUrl,
  markImageDecoded,
  predecodeImage,
  retainImageBlobUrl,
} from './imageBlobCache'

type Props = {
  text: string
  streaming?: boolean
  onImageClick?: (src: string, alt: string) => void
  highlightQuery?: string
  highlightCurrent?: boolean
}

type HighlightSpec = {
  regex: RegExp
  query: string
  current: boolean
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildHighlightSpec(query?: string, current = false): HighlightSpec | undefined {
  const trimmed = query?.trim()
  if (!trimmed) return undefined
  return {
    regex: new RegExp(`(${escapeRegExp(trimmed)})`, 'gi'),
    query: trimmed.toLocaleLowerCase(),
    current,
  }
}

function renderHighlightedText(
  text: string,
  highlight: HighlightSpec | undefined,
  keyPrefix: string,
): React.ReactNode {
  if (!highlight || !text) return text
  const parts = text.split(highlight.regex)
  if (parts.length <= 1) return text
  const cls = highlight.current ? 'chats-find-hit is-current' : 'chats-find-hit'
  return parts.map((part, idx) =>
    part && part.toLocaleLowerCase() === highlight.query ? (
      <mark key={`${keyPrefix}-m${idx}`} className={cls}>
        {part}
      </mark>
    ) : (
      part
    ),
  )
}

const SAFE_IMAGE_SRC_RE =
  /^(?:\/api\/chats-attachments\/|agents-media:|https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/|https:\/\/|data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,|blob:)/i
const STORED_ATTACHMENT_RE = /^\/api\/chats-attachments\/([^/?#]+)(?:\?.*)?$/

function sanitizeDownloadFilename(raw: string, fallback = 'generated-image.png'): string {
  const cleaned = raw.replace(/[/\\:*?"<>|]+/g, '-').trim()
  if (!cleaned) return fallback
  return /\.[a-z0-9]{2,5}$/i.test(cleaned) ? cleaned : `${cleaned}.png`
}

async function copyImageElementToClipboard(img: HTMLImageElement | null, src: string): Promise<boolean> {
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      let blob: Blob | null = null
      if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
        const canvas = document.createElement('canvas')
        canvas.width = img.naturalWidth
        canvas.height = img.naturalHeight
        const ctx = canvas.getContext('2d')
        if (ctx) {
          ctx.drawImage(img, 0, 0)
          blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
        }
      }
      if (!blob) {
        const res = await fetch(src)
        if (res.ok) {
          const fetched = await res.blob()
          blob = fetched.type === 'image/png' ? fetched : await createImageBitmap(fetched).then((bmp) => {
            const canvas = document.createElement('canvas')
            canvas.width = bmp.width
            canvas.height = bmp.height
            const ctx = canvas.getContext('2d')
            ctx?.drawImage(bmp, 0, 0)
            bmp.close()
            return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
          })
        }
      }
      if (blob) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
        return true
      }
    } catch {
      // Fall through to text URL fallback.
    }
  }
  try {
    await navigator.clipboard.writeText(src)
    return true
  } catch {
    return false
  }
}

const MarkdownImageFigure = memo(function MarkdownImageFigure({
  src,
  alt,
  downloadName,
  isZh,
  onImageClick,
  onError,
}: {
  src: string
  alt: string
  downloadName?: string
  isZh: boolean
  onImageClick?: (src: string, alt: string) => void
  onError: () => void
}) {
  const imgRef = useRef<HTMLImageElement>(null)
  const [loaded, setLoaded] = useState(() => isImagePredecoded(src))
  const [copyState, setCopyState] = useState<'ready' | 'copied' | 'failed'>('ready')
  const copyTimerRef = useRef<number | null>(null)

  useLayoutEffect(() => {
    const alreadyReady =
      isImagePredecoded(src) ||
      Boolean(imgRef.current?.complete && (imgRef.current?.naturalWidth ?? 0) > 0)
    setLoaded(alreadyReady)
  }, [src])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  const handleDownload = async (e: React.MouseEvent) => {
    e.stopPropagation()
    const filename = sanitizeDownloadFilename(downloadName || alt || 'image.png')
    const triggerAnchor = (href: string) => {
      const a = document.createElement('a')
      a.href = href
      a.download = filename
      a.rel = 'noopener noreferrer'
      document.body.appendChild(a)
      a.click()
      a.remove()
    }
    if (src.startsWith('blob:') || src.startsWith('data:')) {
      triggerAnchor(src)
      return
    }
    try {
      const res = await fetch(src)
      if (!res.ok) throw new Error('download failed')
      const blob = await res.blob()
      const objectUrl = URL.createObjectURL(blob)
      triggerAnchor(objectUrl)
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 4000)
    } catch {
      triggerAnchor(src)
    }
  }

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    const ok = await copyImageElementToClipboard(imgRef.current, src)
    setCopyState(ok ? 'copied' : 'failed')
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null
      setCopyState('ready')
    }, 1500)
  }

  const image = (
    <img
      ref={imgRef}
      src={src}
      alt={alt}
      decoding="async"
      className={`chats-inline-img${loaded ? ' is-loaded' : ''}`}
      data-chats-image-preview="true"
      onLoad={() => {
        markImageDecoded(src)
        setLoaded(true)
      }}
      onError={onError}
    />
  )

  return (
    <figure className={`chats-image-figure${loaded ? ' is-loaded' : ''}`} data-quote-ignore="true">
      {!loaded && (
        <div className="chats-img-skeleton chats-img-skeleton-overlay" aria-hidden="true">
          <Icon name="file-media" />
        </div>
      )}
      {onImageClick ? (
        <button type="button" className="chats-reply-image" onClick={() => onImageClick(src, alt)}>
          {image}
        </button>
      ) : (
        image
      )}
      <div className="chats-image-actions" role="toolbar" aria-label={isZh ? '图片操作' : 'Image actions'}>
        <button
          type="button"
          className="chats-image-action-btn"
          title={isZh ? '下载图片' : 'Download image'}
          aria-label={isZh ? '下载图片' : 'Download image'}
          onClick={(e) => void handleDownload(e)}
        >
          <Icon name="desktop-download" />
        </button>
        <button
          type="button"
          className={`chats-image-action-btn${copyState === 'copied' ? ' is-copied' : ''}`}
          title={copyState === 'copied' ? (isZh ? '已复制' : 'Copied') : (isZh ? '复制图片' : 'Copy image')}
          aria-label={copyState === 'copied' ? (isZh ? '已复制' : 'Copied') : (isZh ? '复制图片' : 'Copy image')}
          onClick={(e) => void handleCopy(e)}
        >
          <Icon name={copyState === 'copied' ? 'check' : 'copy'} />
          {copyState === 'copied' && <span className="chats-image-action-label">{isZh ? '已复制' : 'Copied'}</span>}
        </button>
        {onImageClick && (
          <button
            type="button"
            className="chats-image-action-btn"
            title={isZh ? '放大查看' : 'Zoom'}
            aria-label={isZh ? '放大查看' : 'Zoom'}
            onClick={(e) => {
              e.stopPropagation()
              onImageClick(src, alt)
            }}
          >
            <Icon name="screen-full" />
          </button>
        )}
      </div>
    </figure>
  )
})

const ChatsMarkdownImage = memo(function ChatsMarkdownImage({
  storedName,
  alt,
  onImageClick,
}: {
  storedName: string
  alt: string
  onImageClick?: (src: string, alt: string) => void
}) {
  const { language } = useI18n()
  const isZh = language === 'zh-CN'
  const webUrl =
    api.mode === 'web'
      ? `/api/chats-attachments/${encodeURIComponent(storedName)}?client=${encodeURIComponent(sessionStorage.getItem('aexus-bot-client') || '')}`
      : ''
  const [blobSrc, setBlobSrc] = useState(() => (webUrl ? '' : getCachedImageBlobUrl(storedName) || ''))
  const [error, setError] = useState('')
  const [retryTick, setRetryTick] = useState(0)

  useEffect(() => {
    if (webUrl) return
    let active = true
    let release: (() => void) | null = null
    setError('')
    const cached = getCachedImageBlobUrl(storedName)
    if (cached) {
      release = retainImageBlobUrl(storedName)
      setBlobSrc(cached)
      void predecodeImage(cached)
      return () => {
        active = false
        release?.()
      }
    }
    setBlobSrc('')
    void loadStoredImageBlobUrl(storedName)
      .then((url) => predecodeImage(url))
      .then((url) => {
        if (!active) return
        release = retainImageBlobUrl(storedName)
        setBlobSrc(url)
      })
      .catch((cause) => {
        if (active) setError((cause as Error).message || (isZh ? '图片加载失败' : 'Image unavailable'))
      })
    return () => {
      active = false
      release?.()
    }
  }, [storedName, webUrl, retryTick, isZh])

  const resolvedSrc = webUrl || blobSrc

  if (error) {
    return (
      <button
        type="button"
        className="attachment-pill"
        title={error || alt}
        aria-label={isZh ? '重试加载图片' : 'Retry image'}
        onClick={() => {
          invalidateCachedImageBlob(storedName)
          setBlobSrc('')
          setError('')
          setRetryTick((n) => n + 1)
        }}
      >
        <Icon name="refresh" />
        <span>{isZh ? '图片加载失败 · 重试' : 'Image unavailable · Retry'}</span>
      </button>
    )
  }

  if (!resolvedSrc) {
    return (
      <div className="chats-img-skeleton" role="status" aria-label={alt || (isZh ? '加载图片中…' : 'Loading image…')}>
        <Icon name="file-media" />
        <span>{isZh ? '加载图片中…' : 'Loading image…'}</span>
      </div>
    )
  }

  const downloadName = storedName.replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i, '') || alt

  return (
    <MarkdownImageFigure
      src={resolvedSrc}
      alt={alt}
      downloadName={downloadName}
      isZh={isZh}
      onImageClick={onImageClick}
      onError={() => setError(isZh ? '图片加载失败，重试' : 'Image unavailable · Retry')}
    />
  )
})

const ExternalMarkdownImage = memo(function ExternalMarkdownImage({
  src,
  alt,
  onImageClick,
}: {
  src: string
  alt: string
  onImageClick?: (src: string, alt: string) => void
}) {
  const { language } = useI18n()
  const isZh = language === 'zh-CN'
  const [failed, setFailed] = useState(false)
  const [retryTick, setRetryTick] = useState(0)

  if (failed) {
    return (
      <button
        type="button"
        className="attachment-pill"
        title={src}
        aria-label={isZh ? '重试加载图片' : 'Retry image'}
        onClick={() => {
          setFailed(false)
          setRetryTick((n) => n + 1)
        }}
      >
        <Icon name="refresh" />
        <span>{isZh ? '图片加载失败 · 重试' : 'Image unavailable · Retry'}</span>
      </button>
    )
  }

  const resolvedSrc = retryTick > 0 && /^https?:\/\//i.test(src)
    ? `${src}${src.includes('?') ? '&' : '?'}_r=${retryTick}`
    : src

  return (
    <MarkdownImageFigure
      src={resolvedSrc}
      alt={alt}
      isZh={isZh}
      onImageClick={onImageClick}
      onError={() => setFailed(true)}
    />
  )
})

const CODE_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'def', 'del',
  'delete', 'do', 'elif', 'else', 'enum', 'except', 'export', 'extends', 'false', 'finally', 'fn', 'for', 'from',
  'func', 'function', 'go', 'if', 'impl', 'import', 'in', 'instanceof', 'interface', 'is', 'lambda', 'let', 'match',
  'mut', 'new', 'nil', 'none', 'None', 'not', 'null', 'or', 'package', 'pass', 'private', 'protected', 'pub',
  'public', 'raise', 'readonly', 'return', 'self', 'static', 'struct', 'super', 'switch', 'this', 'throw', 'trait',
  'true', 'True', 'False', 'try', 'type', 'typeof', 'undefined', 'use', 'var', 'void', 'while', 'with', 'yield',
  'SELECT', 'FROM', 'WHERE', 'JOIN', 'INSERT', 'INTO', 'UPDATE', 'DELETE', 'CREATE', 'TABLE', 'ORDER', 'BY', 'GROUP',
])

const CODE_TOKEN_SLASH_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b|\b[A-Z][A-Za-z0-9_]*\b|\b[a-zA-Z_$][a-zA-Z0-9_$]*(?=\s*\()|\b[a-zA-Z_$][a-zA-Z0-9_$]*\b)/g

const CODE_TOKEN_HASH_RE =
  /(#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b|\b[A-Z][A-Za-z0-9_]*\b|\b[a-zA-Z_$][a-zA-Z0-9_$]*(?=\s*\()|\b[a-zA-Z_$][a-zA-Z0-9_$]*\b)/g

function highlightCode(code: string, lang: string, highlight?: HighlightSpec): React.ReactNode {
  if (!code || code.length > 24_000) return highlight ? renderHighlightedText(code, highlight, 'code') : code
  const normalized = lang.trim().toLowerCase()
  const allowHashComment = ['py', 'python', 'sh', 'bash', 'zsh', 'shell', 'yaml', 'yml', 'toml', 'rb', 'ruby', 'r', 'perl'].includes(normalized)
  const tokenRe = allowHashComment ? CODE_TOKEN_HASH_RE : CODE_TOKEN_SLASH_RE
  const nodes: React.ReactNode[] = []
  let last = 0
  let match: RegExpExecArray | null
  let idx = 0
  tokenRe.lastIndex = 0
  while ((match = tokenRe.exec(code)) !== null) {
    const token = match[0]
    if (match.index > last) {
      const gap = code.slice(last, match.index)
      nodes.push(highlight ? renderHighlightedText(gap, highlight, `cg-${idx++}`) : gap)
    }
    let cls = ''
    if (token.startsWith('//') || token.startsWith('/*') || (allowHashComment && token.startsWith('#'))) {
      cls = 'tok-comment'
    } else if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) {
      cls = 'tok-string'
    } else if (/^\d/.test(token)) {
      cls = 'tok-number'
    } else if (CODE_KEYWORDS.has(token)) {
      cls = 'tok-keyword'
    } else if (/^[A-Z]/.test(token)) {
      cls = 'tok-type'
    } else if (code[match.index + token.length] === '(' || /^\s*\(/.test(code.slice(match.index + token.length, match.index + token.length + 4))) {
      cls = 'tok-fn'
    }
    const content = highlight ? renderHighlightedText(token, highlight, `ct-${idx}`) : token
    if (cls) nodes.push(<span key={idx++} className={cls}>{content}</span>)
    else nodes.push(content)
    last = match.index + token.length
  }
  if (last < code.length) {
    const tail = code.slice(last)
    nodes.push(highlight ? renderHighlightedText(tail, highlight, `ce-${idx++}`) : tail)
  }
  return nodes
}

const CodeBlock = memo(function CodeBlock({
  lang,
  code,
  highlight,
}: {
  lang: string
  code: string
  highlight?: HighlightSpec
}) {
  const { language } = useI18n()
  const zh = language === 'zh-CN'
  const [copyState, setCopyState] = useState<'ready' | 'copied' | 'failed'>('ready')
  const [wrapped, setWrapped] = useState(false)
  const timerRef = useRef<number | null>(null)
  const highlighted = useMemo(() => highlightCode(code, lang, highlight), [code, lang, highlight])
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])
  const copy = async () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    try {
      await navigator.clipboard.writeText(code)
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      setCopyState('ready')
    }, 1500)
  }
  return (
    <div className={`chats-code-block${wrapped ? ' is-wrapped' : ''}`}>
      <div className="chats-code-header">
        <span className="chats-code-lang">{lang || 'code'}</span>
        <div className="chats-code-actions">
          <button
            type="button"
            className={`code-wrap-btn${wrapped ? ' is-active' : ''}`}
            aria-pressed={wrapped}
            title={zh ? (wrapped ? '取消自动换行' : '自动换行') : (wrapped ? 'Disable word wrap' : 'Wrap lines')}
            aria-label={zh ? (wrapped ? '取消自动换行' : '自动换行') : (wrapped ? 'Disable word wrap' : 'Wrap lines')}
            onClick={() => setWrapped((v) => !v)}
          >
            <Icon name="word-wrap" />
          </button>
          <button
            type="button"
            className={`code-copy-btn${copyState === 'copied' ? ' is-copied' : copyState === 'failed' ? ' is-failed' : ''}`}
            data-copy-code="true"
            onClick={copy}
          >
            <Icon name={copyState === 'copied' ? 'check' : 'copy'} />
            <span>
              {copyState === 'failed' ? (zh ? '复制失败' : 'Copy failed') :
                copyState === 'copied' ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}
            </span>
          </button>
        </div>
      </div>
      <pre>
        <code className={lang ? `language-${lang}` : undefined}>{highlighted}</code>
      </pre>
    </div>
  )
})

function renderInline(
  line: string,
  keyPrefix: string,
  onImageClick?: (src: string, alt: string) => void,
  highlight?: HighlightSpec,
): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  const pattern =
    /(!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\((<https?:\/\/[^<>\s]+>|https?:\/\/(?:[^\s<>()]|\([^()\s]*\))+)\)|`([^`]+)`|\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*]+)\*|(https?:\/\/(?:[^\s<>"\x27\x60()。，；！？【】（）]|\([^()\s]*\))+)|(?<!\\)\$\$(?<dollarBlock>[\s\S]+?)(?<!\\)\$\$|(?<!\\)\\\[(?<bracketBlock>[\s\S]+?)\\\]|(?<!\\)\\\((?<parenInline>[^\n]+?)\\\)|(?<![\\$\w])\$(?![\s$])(?!\d[\d,.]*[kKmMbB%]?\s+[a-zA-Z\u4e00-\u9fff])(?<dollarInline>(?:\\.|[^\\$\n])+?)(?<!\s)\$(?![\d$\w]))/g
  let last = 0
  let match: RegExpExecArray | null
  let idx = 0
  while ((match = pattern.exec(line)) !== null) {
    if (match.index > last) {
      const plain = line.slice(last, match.index)
      nodes.push(highlight ? renderHighlightedText(plain, highlight, `${keyPrefix}-t${idx++}`) : plain)
    }
    const key = `${keyPrefix}-${idx++}`
    const displayMath = match.groups?.dollarBlock ?? match.groups?.bracketBlock
    const inlineMath = match.groups?.parenInline ?? match.groups?.dollarInline
    if (displayMath !== undefined || inlineMath !== undefined) {
      nodes.push(<MathFormula key={key} display={displayMath !== undefined} text={(displayMath ?? inlineMath ?? '').trim()} />)
    } else if (match[1].startsWith('![')) {
      const alt = match[2] || 'image'
      const src = match[3]
      const storedMatch = STORED_ATTACHMENT_RE.exec(src)
      if (storedMatch) {
        let storedName = storedMatch[1]
        try {
          storedName = decodeURIComponent(storedMatch[1])
        } catch {
          // Keep raw token if malformed percent-encoding.
        }
        nodes.push(<ChatsMarkdownImage key={key} storedName={storedName} alt={alt} onImageClick={onImageClick} />)
      } else if (!SAFE_IMAGE_SRC_RE.test(src)) {
        nodes.push(highlight ? renderHighlightedText(alt, highlight, `${key}-alt`) : alt)
      } else {
        nodes.push(<ExternalMarkdownImage key={key} src={src} alt={alt} onImageClick={onImageClick} />)
      }
    } else if (match[4] && match[5]) {
      const href = match[5].replace(/^<|>$/g, '')
      const isInApp = /^aexus:\/\//i.test(href)
      nodes.push(
        <a
          key={key}
          href={href}
          className={`aexus-inline-link ${isInApp ? 'is-inapp' : 'is-external'}`}
          data-link-kind={isInApp ? 'inapp' : 'external'}
          target="_blank"
          rel="noopener noreferrer"
        >
          {highlight ? renderHighlightedText(match[4], highlight, `${key}-lnk`) : match[4]}
        </a>,
      )
    } else if (match[6] !== undefined) {
      nodes.push(
        <code key={key} className="chats-inline-code">
          {highlight ? renderHighlightedText(match[6], highlight, `${key}-ic`) : match[6]}
        </code>,
      )
    } else if (match[7] !== undefined) {
      nodes.push(<strong key={key}>{renderInline(match[7], key, onImageClick, highlight)}</strong>)
    } else if (match[8] !== undefined) {
      nodes.push(<del key={key} className="chats-md-del">{renderInline(match[8], key, onImageClick, highlight)}</del>)
    } else if (match[9] !== undefined) {
      nodes.push(<em key={key}>{renderInline(match[9], key, onImageClick, highlight)}</em>)
    } else if (match[10]) {
      const url = match[10].replace(/[.,!?:;]+$/, '')
      nodes.push(
        <a
          key={key}
          href={url}
          className="aexus-inline-link is-external"
          data-link-kind="external"
          target="_blank"
          rel="noopener noreferrer"
        >
          {highlight ? renderHighlightedText(url, highlight, `${key}-url`) : url}
        </a>,
        match[10].slice(url.length),
      )
    }
    last = match.index + match[0].length
  }
  if (last < line.length) {
    const rest = line.slice(last)
    nodes.push(highlight ? renderHighlightedText(rest, highlight, `${keyPrefix}-e${idx++}`) : rest)
  }
  return nodes
}

const codeFence = /^(`{3,})[^\S\n]*([^\s`]*)[^\n]*$/
const mathFence = /^ {0,3}(\$\$|\\\[)\s*$/
const hrRule = /^\s*(?:[-*_]\s*){3,}$/
const detailsOpenRe = /^\s*<details(?:\s+open)?>\s*$/i
const detailsCloseRe = /^\s*<\/details>\s*$/i
const summaryRe = /^\s*<summary>(.*?)<\/summary>\s*$/i

function renderTail(
  text: string,
  blockStart: number,
  onImageClick?: Props['onImageClick'],
  highlight?: HighlightSpec,
) {
  const lines = text.split('\n')
  const blocks: React.ReactNode[] = []
  let i = 0
  let blockIdx = blockStart
  let stableLine = 0
  let stableBlocks = 0

  while (i < lines.length) {
    const line = lines[i]

    // Fenced code block
    const fence = codeFence.exec(line)
    if (fence) {
      const closingFence = new RegExp('^`{' + fence[1].length + ',}\\s*$')
      const codeLines: string[] = []
      i++
      while (i < lines.length && !closingFence.test(lines[i])) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      blocks.push(<CodeBlock key={`b-${blockIdx++}`} lang={fence[2]} code={codeLines.join('\n')} highlight={highlight} />)
      continue
    }

    const formula = mathFence.exec(line)
    if (formula) {
      const closing = formula[1] === '$$' ? '$$' : '\\]'
      let end = i + 1
      while (end < lines.length && lines[end].trim() !== closing) end++
      if (end === lines.length) {
        // Leave an incomplete formula in the streaming tail until its closing delimiter arrives.
        const rawFormula = lines.slice(i).join('\n')
        blocks.push(<p key={`b-${blockIdx++}`}>{highlight ? renderHighlightedText(rawFormula, highlight, `mf-${blockIdx}`) : rawFormula}</p>)
        break
      }
      blocks.push(<MathFormula key={`b-${blockIdx++}`} display text={lines.slice(i + 1, end).join('\n').trim()} />)
      i = end + 1
      continue
    }

    // Collapsible <details> block
    if (detailsOpenRe.test(line)) {
      const isOpen = /\bopen\b/i.test(line)
      let summaryText = ''
      const bodyLines: string[] = []
      i++
      if (i < lines.length && summaryRe.test(lines[i])) {
        summaryText = summaryRe.exec(lines[i])?.[1] ?? ''
        i++
      }
      while (i < lines.length && !detailsCloseRe.test(lines[i])) {
        bodyLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      const nested = renderTail(bodyLines.join('\n'), blockIdx * 100, onImageClick, highlight)
      blocks.push(
        <details key={`b-${blockIdx++}`} className="chats-md-details" open={isOpen || undefined}>
          <summary>{summaryText ? renderInline(summaryText, `sum-${blockIdx}`, onImageClick, highlight) : 'Details'}</summary>
          <div className="chats-md-details-body">{nested.blocks}</div>
        </details>,
      )
      continue
    }

    // Horizontal rule
    if (hrRule.test(line)) {
      blocks.push(<hr key={`b-${blockIdx++}`} className="chats-md-hr" />)
      i++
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
      const separatorCells = parseRow(lines[i + 1])
      const alignments: Array<'left' | 'center' | 'right' | undefined> = headers.map((_, ci) => {
        const spec = (separatorCells[ci] ?? '').trim()
        if (spec.startsWith(':') && spec.endsWith(':')) return 'center'
        if (spec.endsWith(':')) return 'right'
        if (spec.startsWith(':')) return 'left'
        return undefined
      })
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
                  <th key={ci} style={alignments[ci] ? { textAlign: alignments[ci] } : undefined}>
                    {renderInline(h, `th-${blockIdx}-${ci}`, onImageClick, highlight)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td key={ci} style={alignments[ci] ? { textAlign: alignments[ci] } : undefined}>
                      {renderInline(r[ci] ?? '', `td-${blockIdx}-${ri}-${ci}`, onImageClick, highlight)}
                    </td>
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
      const content = renderInline(heading[2], `h-${blockIdx}`, onImageClick, highlight)
      const Tag = (`h${Math.min(level, 6)}`) as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
      blocks.push(<Tag key={`b-${blockIdx++}`}>{content}</Tag>)
      i++
      continue
    }

    // Unordered list (including task list checkboxes)
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''))
        i++
      }
      const hasTasks = items.some((item) => /^\[[ xX]\]\s+/.test(item))
      blocks.push(
        <ul key={`b-${blockIdx++}`} className={hasTasks ? 'chats-md-task-list' : undefined}>
          {items.map((item, li) => {
            const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(item)
            if (taskMatch) {
              const checked = taskMatch[1].toLowerCase() === 'x'
              return (
                <li key={li} className="chats-md-task-item">
                  <input type="checkbox" checked={checked} readOnly disabled className="chats-md-task-check" />
                  <span>{renderInline(taskMatch[2], `ul-${blockIdx}-${li}`, onImageClick, highlight)}</span>
                </li>
              )
            }
            return <li key={li}>{renderInline(item, `ul-${blockIdx}-${li}`, onImageClick, highlight)}</li>
          })}
        </ul>,
      )
      continue
    }

    // Ordered list
    const orderedItem = /^\s*(\d+)\.\s+/.exec(line)
    if (orderedItem) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''))
        i++
      }
      blocks.push(
        <ol key={`b-${blockIdx++}`} start={Number(orderedItem[1])}>
          {items.map((item, li) => (
            <li key={li}>{renderInline(item, `ol-${blockIdx}-${li}`, onImageClick, highlight)}</li>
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
          {renderInline(quoteLines.join(' '), `bq-${blockIdx}`, onImageClick, highlight)}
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
      !codeFence.test(lines[i]) &&
      !mathFence.test(lines[i]) &&
      !hrRule.test(lines[i]) &&
      !detailsOpenRe.test(lines[i]) &&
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
        {renderInline(paraLines.join('\n'), `p-${blockIdx}`, onImageClick, highlight)}
      </p>,
    )
  }

  return { blocks, stableBlocks, stableLength: lines.slice(0, stableLine).reduce((length, line) => length + line.length + 1, 0) }
}

export const WebAiMarkdown = memo(function WebAiMarkdown({
  text,
  streaming,
  onImageClick,
  highlightQuery,
  highlightCurrent,
}: Props) {
  const highlight = useMemo(
    () => buildHighlightSpec(highlightQuery, Boolean(highlightCurrent)),
    [highlightQuery, highlightCurrent],
  )
  const highlightKey = highlight ? `${highlight.query}:${highlight.current ? '1' : '0'}` : ''
  const committed = useRef<{
    prefix: string
    blocks: React.ReactNode[]
    onImageClick: Props['onImageClick']
    highlightKey: string
  }>(null)
  const source = text.replace(/\r\n/g, '\n')
  const cached = committed.current
  const prefix =
    cached?.onImageClick === onImageClick &&
    cached?.highlightKey === highlightKey &&
    source.startsWith(cached?.prefix ?? '')
      ? cached
      : null
  const offset = prefix?.prefix.length ?? 0
  const tail = renderTail(source.slice(offset), prefix?.blocks.length ?? 0, onImageClick, highlight)
  useLayoutEffect(() => {
    if (!streaming) committed.current = null
    else if (tail.stableLength || !prefix) committed.current = {
      prefix: source.slice(0, offset + tail.stableLength),
      blocks: [...(prefix?.blocks ?? []), ...tail.blocks.slice(0, tail.stableBlocks)],
      onImageClick,
      highlightKey,
    }
  }, [streaming, source, offset, tail.stableLength, tail.stableBlocks, onImageClick, highlightKey])
  if (!source) return null
  return <div className="chats-markdown">{prefix?.blocks}{tail.blocks}</div>
})
