import {memo,useEffect,useMemo,useRef,useState} from 'react'
import type {HLJSApi} from 'highlight.js'
import {Icon} from '../components/Icon'
import {translate as uiText,useI18n} from '../i18n'
import {useMessageCopy} from './useMessageCopy'
import {useMessageRowState} from './MessageViewport'
import {emitAmbientFeedback} from './ambientFeedback'

let syntaxLibrary:Promise<HLJSApi>|undefined
let loadedSyntax:HLJSApi|null=null

const STREAM_HIGHLIGHT_THROTTLE_MS=120
const MAX_CODE_HIGHLIGHT_CACHE=500

type CachedHighlight={value:string;language?:string}|null
const codeHighlightCache=new Map<string,CachedHighlight>()

function getCachedHighlight(key:string):CachedHighlight|undefined{
 if(!codeHighlightCache.has(key))return undefined
 const hit=codeHighlightCache.get(key)??null
 codeHighlightCache.delete(key)
 codeHighlightCache.set(key,hit)
 return hit
}

function setCachedHighlight(key:string,value:CachedHighlight):void{
 if(codeHighlightCache.has(key))codeHighlightCache.delete(key)
 else if(codeHighlightCache.size>=MAX_CODE_HIGHLIGHT_CACHE){
  const oldest=codeHighlightCache.keys().next().value
  if(oldest!==undefined)codeHighlightCache.delete(oldest)
 }
 codeHighlightCache.set(key,value)
}

/** Plain text stays complete; rapid streaming throttles syntax parsing and large payloads skip sync detection. */
export const MessageCodeBlock=memo(function MessageCodeBlock({text,language='',stateKey='code'}:{text:string;language?:string;stateKey?:string}){
 useI18n()
 const [wrap,setWrap]=useMessageRowState('code-wrap:'+stateKey,false),[highlight,setHighlight]=useState(()=>loadedSyntax),clipboard=useMessageCopy(text)
 const [highlightedText,setHighlightedText]=useState(text)
 const lastUpdateRef=useRef(0)
 useEffect(()=>{if(loadedSyntax){setHighlight(loadedSyntax);return}let alive=true;void (syntaxLibrary??=import('highlight.js/lib/common').then(module=>loadedSyntax=module.default)).then(value=>{if(alive)setHighlight(value)}).catch(()=>{});return()=>{alive=false}},[])
 useEffect(()=>{
  if(text===highlightedText)return
  const now=Date.now()
  if(!lastUpdateRef.current||now-lastUpdateRef.current>=STREAM_HIGHLIGHT_THROTTLE_MS){
   lastUpdateRef.current=now
   setHighlightedText(text)
   return
  }
  const timer=setTimeout(()=>{lastUpdateRef.current=Date.now();setHighlightedText(text)},STREAM_HIGHLIGHT_THROTTLE_MS)
  return()=>clearTimeout(timer)
 },[text,highlightedText])
 const syntax=useMemo<CachedHighlight>(()=>{
  if(!highlight||highlightedText!==text||text.length>100000)return null
  const cacheKey=language+'\0'+text
  const cached=getCachedHighlight(cacheKey)
  if(cached!==undefined)return cached
  let result:CachedHighlight=null
  if(language){
   if(highlight.getLanguage(language)){
    const parsed=highlight.highlight(text,{language,ignoreIllegals:true})
    result={value:parsed.value,language:parsed.language}
   }
  }else if(text.length<=20000){
   const parsed=highlight.highlightAuto(text)
   result={value:parsed.value,language:parsed.language}
  }
  setCachedHighlight(cacheKey,result)
  return result
 },[text,highlightedText,language,highlight])
 const name=highlight?.getLanguage(language||syntax?.language||'')?.name||language||uiText('Plain text')
 const codeLanguage=language||syntax?.language||'plaintext'
 const lineCount=useMemo(()=>text?text.split('\n').length:0,[text])
 const copied=clipboard.status==='Copied'
 const copyCode=async()=>{
  if(await clipboard.copy()){
   emitAmbientFeedback({icon:'check',tone:'success',label:uiText('Copied code'),detail:name})
  }
 }
 return <div className="rich-code-block" data-code-language={codeLanguage}>
  <div className="rich-code-toolbar" data-quote-ignore>
   <span className="rich-code-language" title={name}><Icon name="code"/>{name}</span>
   {lineCount>=2&&<span className="rich-code-lines" aria-hidden="true">{uiText('{0} lines',[lineCount])}</span>}
   <button type="button" aria-label={uiText('Wrap code lines')} title={uiText('Wrap code lines')} aria-pressed={wrap} onClick={()=>setWrap(!wrap)}><Icon name="word-wrap"/></button>
   <button type="button" className="rich-code-copy" data-copied={copied?'true':undefined} aria-label={uiText('Copy code')} title={uiText('Copy code')} onClick={()=>void copyCode()}><Icon name={copied?'check':'copy'}/><span role="status">{uiText(clipboard.status||'Copy code')}</span></button>
  </div>
  <pre tabIndex={0} aria-label={uiText('Code block')} data-wrap={wrap||undefined}>{syntax?<code className={'hljs language-'+codeLanguage} dangerouslySetInnerHTML={{__html:syntax.value}}/>:<code className={'language-'+codeLanguage}>{text}</code>}</pre>
 </div>
})
