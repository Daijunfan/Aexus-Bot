import {remarkMessageInline} from '../../../shared/message-inline-format'
import {translate as t} from '../i18n'
import {createContext,memo,useContext,useEffect,useMemo,useState,type ComponentProps,type ReactNode} from 'react'
import Markdown,{defaultUrlTransform,type ExtraProps} from 'react-markdown'
import {messageImageIndex} from '../../../shared/message-inline-images'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkParse from 'remark-parse'
import {unified} from 'unified'
import {api} from '../api'
import {MessageCodeBlock} from './MessageCodeBlock'
import '../styles/rich-message-text.css'

class BoundedLru<K,V>{
  private readonly map=new Map<K,V>()
  constructor(private readonly capacity:number){}
  get(key:K):V|undefined{
    const value=this.map.get(key)
    if(value!==undefined){
      this.map.delete(key)
      this.map.set(key,value)
    }
    return value
  }
  set(key:K,value:V):void{
    if(this.map.has(key))this.map.delete(key)
    else if(this.map.size>=this.capacity){
      const oldest=this.map.keys().next().value
      if(oldest!==undefined)this.map.delete(oldest)
    }
    this.map.set(key,value)
  }
}

const REMARK_PLUGINS=[remarkGfm,remarkMath,remarkMessageInline]
const PLAIN_PROSE_UNSAFE=/[*_`~[\]()<>\\$#|!&\n\t+]/
const PLAIN_PROSE_URL=/(?:https?|mailto):|www\./i
const PLAIN_PROSE_LIST=/^\s*(?:\d+\.|[-])\s/
const MAX_CACHEABLE_MARKDOWN_LENGTH=80_000

const mathDelimiterCache=new BoundedLru<string,string>(1500)
const richMarkdownTreeCache=new BoundedLru<string,ReactNode>(1500)
const katexHtmlCache=new BoundedLru<string,string>(500)

type KatexApi = typeof import('katex').default
let loadedKatex: KatexApi | null = null
let loadingKatexPromise: Promise<KatexApi> | null = null

function ensureKatex(): Promise<KatexApi> {
  if (loadedKatex) return Promise.resolve(loadedKatex)
  if (!loadingKatexPromise) {
    loadingKatexPromise = Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css'),
    ]).then(([mod]) => {
      loadedKatex = (mod as any).default ?? mod
      return loadedKatex!
    })
  }
  return loadingKatexPromise
}

type MarkdownNode={type:string;position?:{start:{offset?:number};end:{offset?:number}};children?:MarkdownNode[]}
const delimiterParser=unified().use(remarkParse).use(remarkGfm).use(remarkMath)

/** Adapt TeX delimiters only outside Markdown code, HTML, links and existing math. */
export function mathMarkdown(text:string):string{
  if(!/\\[([]/.test(text))return text
  if(text.length<=MAX_CACHEABLE_MARKDOWN_LENGTH){
    const cached=mathDelimiterCache.get(text)
    if(cached!==undefined)return cached
  }
  const protectedRanges:[number,number][]=[]
  const visit=(node:MarkdownNode)=>{
    if(['code','inlineCode','html','link','image','definition','math','inlineMath'].includes(node.type)){
      const start=node.position?.start.offset,end=node.position?.end.offset
      if(start!==undefined&&end!==undefined)protectedRanges.push([start,end])
    }else node.children?.forEach(visit)
  }
  visit(delimiterParser.parse(text) as MarkdownNode)
  const escaped=(at:number)=>{let count=0;while(at>0&&text[--at]==='\\')count++;return count%2===1}
  const adapted=text.replace(/\\\(([\s\S]*?)\\\)|\\\[([\s\S]*?)\\\]/g,(raw,inline:string|undefined,block:string|undefined,offset:number)=>{
    if(escaped(offset)||escaped(offset+raw.length-2)||protectedRanges.some(([start,end])=>start<offset+raw.length&&end>offset))return raw
    const value=inline??block??''
    // A dollar in the expression would introduce a second Markdown delimiter grammar.
    if(value.includes('$'))return raw
    return inline!==undefined?'$'+value+'$':'\n\n$$\n'+value.trim()+'\n$$\n\n'
  })
  if(text.length<=MAX_CACHEABLE_MARKDOWN_LENGTH)mathDelimiterCache.set(text,adapted)
  return adapted
}

const MathFormula=memo(function MathFormula({text,display=false}:{text:string;display?:boolean}){
  const [ready,setReady]=useState(()=>loadedKatex!==null)
  useEffect(()=>{
    if(loadedKatex){if(!ready)setReady(true);return}
    let active=true
    void ensureKatex().then(()=>{if(active)setReady(true)})
    return()=>{active=false}
  },[ready])
  const html=useMemo(()=>{
    if(!ready||!loadedKatex)return null
    const cacheKey=(display?'1:':'0:')+text
    const cached=katexHtmlCache.get(cacheKey)
    if(cached!==undefined)return cached
    const rendered=loadedKatex.renderToString(text,{displayMode:display,throwOnError:false,trust:false,strict:'ignore',maxSize:20,maxExpand:1000,macros:{}})
    if(text.length<=12_000)katexHtmlCache.set(cacheKey,rendered)
    return rendered
  },[ready,text,display])
  if(html===null){
    return <code className={'rich-math '+(display?'rich-math-block':'rich-math-inline')} data-quote-atomic>{text}</code>
  }
  return <span className={'rich-math '+(display?'rich-math-block':'rich-math-inline')} data-quote-atomic dangerouslySetInnerHTML={{__html:html}}/>
})

type RichRenderEnv={
  stateKey:string
  images:boolean
  markdown:string
  onOpenLink?:(url:string)=>void
  renderImage?:(url:string,alt:string)=>ReactNode
}
const RichRenderContext=createContext<RichRenderEnv>({stateKey:'body',images:true,markdown:''})

// Stable module-level components allow parsed Markdown element trees to be cached across virtualized remounts.
function MessageAnchor({href,children}:ComponentProps<'a'>){
  const {onOpenLink}=useContext(RichRenderContext)
  return href&&/^https?:\/\//i.test(href)?(
    <a
      href={href}
      onClick={event=>{
        event.preventDefault()
        if(onOpenLink)onOpenLink(href)
        else void api.call('external.open',{url:href})
      }}
    >
      {children}
    </a>
  ):(
    <span>{children}</span>
  )
}

function MessageInlineImage({src,alt}:ComponentProps<'img'>){
  const {renderImage,images}=useContext(RichRenderContext)
  return renderImage?.(String(src??''),alt??'')??(images?<img src={src} alt={alt}/>:null)
}

function MessageInlineCode({node,className:codeClassName,children}:ComponentProps<'code'>&ExtraProps){
  const {markdown}=useContext(RichRenderContext)
  if(!codeClassName?.split(' ').includes('math-inline'))return <code className={codeClassName}>{children}</code>
  const start=node?.position?.start.offset,end=node?.position?.end.offset
  // Common prices such as "$5 and $10" are prose, not a formula ending before a digit.
  if(start!==undefined&&end!==undefined&&markdown[start+1]!=='$'&&/\d/.test(markdown[end]??'')){
    return <span>{markdown.slice(start,end)}</span>
  }
  return <MathFormula text={String(children)}/>
}

function MessagePre({node,children,...props}:ComponentProps<'pre'>&ExtraProps){
  const {stateKey}=useContext(RichRenderContext)
  const child=node?.children[0]
  if(child?.type!=='element'||child.tagName!=='code')return <pre {...props}>{children}</pre>
  const classes=Array.isArray(child.properties.className)?child.properties.className:[],text=child.children.map(n=>n.type==='text'?n.value:'').join('')
  if(classes.includes('language-math'))return <MathFormula display text={text}/>
  const language=classes.find(value=>typeof value==='string'&&value.startsWith('language-'))?.toString().slice(9)
  // mdast-util-to-hast adds one structural newline to nonempty code values.
  return <MessageCodeBlock text={text.replace(/\n$/,'')} language={language} stateKey={stateKey+':'+(node?.position?.start.offset??0)}/>
}

function MessageSpoiler({children}:ComponentProps<'span'>){const [revealed,setRevealed]=useState(false);return <span className="message-spoiler" data-revealed={revealed} role={revealed?undefined:'button'} tabIndex={revealed?undefined:0} aria-label={revealed?undefined:t('Reveal hidden text')} onClick={()=>setRevealed(true)} onKeyDown={event=>{if(!revealed&&['Enter',' '].includes(event.key)){event.preventDefault();setRevealed(true)}}}><span aria-hidden={!revealed}>{children}</span></span>}
function MessageSpan({node,children}:ComponentProps<'span'>&ExtraProps){return node?.properties['data-message-spoiler']==='true'?<MessageSpoiler key={node?.position?.start?.offset??'spoiler'}>{children}</MessageSpoiler>:<span>{children}</span>}

const STATIC_COMPONENTS={
  a:MessageAnchor,
  img:MessageInlineImage,
  code:MessageInlineCode,
  pre:MessagePre,
  span:MessageSpan,
}
const transformUrlDefault=(url:string)=>defaultUrlTransform(url)
const transformUrlWithInlineImages=(url:string,key:string)=>key==='src'&&messageImageIndex(url)!==undefined?url:defaultUrlTransform(url)

/** Shared display only: callers retain the original text for copy, save and forwarding. */
export const RichMessageText=memo(function RichMessageText({text,className='',images=true,onOpenLink,quoteText=false,stateKey='body',streaming=false,renderImage}:{text:string;className?:string;images?:boolean;onOpenLink?:(url:string)=>void;quoteText?:boolean;stateKey?:string;streaming?:boolean;renderImage?:(url:string,alt:string)=>ReactNode}){
  const trimmed=text.trim()
  const isPlainProse=!renderImage&&!streaming&&trimmed.length>0&&!PLAIN_PROSE_UNSAFE.test(trimmed)&&!PLAIN_PROSE_URL.test(trimmed)&&!PLAIN_PROSE_LIST.test(trimmed)
  const markdown=useMemo(()=>isPlainProse?text:mathMarkdown(text),[text,isPlainProse])
  const hasRenderImage=Boolean(renderImage)
  const env=useMemo<RichRenderEnv>(()=>({stateKey,images,markdown,onOpenLink,renderImage}),[stateKey,images,markdown,onOpenLink,renderImage])
  const renderedTree=useMemo(()=>{
    if(isPlainProse)return null
    const canCache=!streaming&&markdown.length<=MAX_CACHEABLE_MARKDOWN_LENGTH
    const cacheKey=(hasRenderImage?'1\u0000':'0\u0000')+markdown
    if(canCache){
      const cached=richMarkdownTreeCache.get(cacheKey)
      if(cached!==undefined)return cached
    }
    const tree=Markdown({
      remarkPlugins:REMARK_PLUGINS,
      urlTransform:hasRenderImage?transformUrlWithInlineImages:transformUrlDefault,
      components:STATIC_COMPONENTS,
      children:markdown,
    })
    if(canCache)richMarkdownTreeCache.set(cacheKey,tree)
    return tree
  },[isPlainProse,streaming,hasRenderImage,markdown])
  if(isPlainProse){
    return <div className={'rich-message-text markdown '+className} data-quote-text={quoteText||undefined}><p>{trimmed}</p></div>
  }
  return <div className={'rich-message-text markdown '+className} data-quote-text={quoteText||undefined}><RichRenderContext.Provider value={env}>{renderedTree}</RichRenderContext.Provider></div>
})
