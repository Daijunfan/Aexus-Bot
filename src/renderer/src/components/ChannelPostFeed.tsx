import {formatMessageClock,formatMessageDateTime,formatShortMonthDay} from '../message-time'
import {memo,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,type CSSProperties} from 'react'
import type {ChannelPost,ChannelView} from '../../../shared/channels'
import {translate as uiText,useI18n} from '../i18n'
import {useSelectionMotion} from '../chat/useSelectionMotion'
import {ChannelAvatar,channelPlatform,formatChannelAuthor} from './ChannelAvatar'
import {ChannelImage} from './ChannelNewsCard'
import {newestPosts,postExcerpt,postPhotos,type ChannelFeedView} from './channel-post-model'
import {Icon} from './Icon'
import {ChannelPostActions} from './ChannelPostActions'
import '../styles/channel-posts.css'

const BOARD_COLUMN_PRESETS = [2, 3, 4, 5, 6] as const

export function BoardColumnsControl({value,onChange}:{value:number|null;onChange:(value:number|null)=>void}){
 const {language}=useI18n()
 const isZh=language==='zh-CN'
 const [open,setOpen]=useState(false)
 const [draft,setDraft]=useState(value===null?'Auto':String(value))
 const [error,setError]=useState(false)
 const wrapRef=useRef<HTMLDivElement>(null)
 const inputRef=useRef<HTMLInputElement>(null)

 useEffect(()=>{
  setDraft(value===null?'Auto':String(value))
  setError(false)
 },[value])

 useEffect(()=>{
  if(!open){setError(false);return}
  const onPointerDown=(event:PointerEvent)=>{
   if(wrapRef.current&&!wrapRef.current.contains(event.target as Node))setOpen(false)
  }
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.key==='Escape'){event.stopPropagation();setOpen(false)}
  }
  window.addEventListener('pointerdown',onPointerDown,true)
  window.addEventListener('keydown',onKeyDown,true)
  return()=>{
   window.removeEventListener('pointerdown',onPointerDown,true)
   window.removeEventListener('keydown',onKeyDown,true)
  }
 },[open])

 const commitDraft=(raw:string)=>{
  const trimmed=raw.trim()
  if(!trimmed||/^auto$/i.test(trimmed)||trimmed==='自动'){
   onChange(null)
   setDraft('Auto')
   setError(false)
   setOpen(false)
   return
  }
  if(/^\d+$/.test(trimmed)){
   const parsed=Number.parseInt(trimmed,10)
   if(parsed>=1&&parsed<=8){
    onChange(parsed)
    setDraft(String(parsed))
    setError(false)
    setOpen(false)
    return
   }
  }
  setError(true)
 }

 const label=value===null?'Auto':isZh?`${value} 列`:`${value}`

 return <div ref={wrapRef} className="board-columns-control" data-board-columns-control="true">
  <button
   type="button"
   className="board-columns-trigger"
   data-board-columns-trigger="true"
   aria-haspopup="dialog"
   aria-expanded={open}
   aria-label={isZh?'每行帖子数':'Posts per row'}
   title={isZh?'调整每行显示的新闻帖子数量（可填 Auto）':'Set posts per row (or Auto)'}
   onClick={()=>setOpen(v=>!v)}
  >
   <Icon name="table"/>
   <span>{label}</span>
   <Icon name="chevron-down"/>
  </button>
  {open&&<div className="board-columns-popover" data-board-columns-popover="true" role="dialog" aria-label={isZh?'每行帖子数':'Posts per row'}>
   <div className="board-columns-popover-head">
    <span>{isZh?'每行帖子数':'Posts per row'}</span>
    <small>{value===null?(isZh?'自动适配':'Auto fit'):(isZh?`固定 ${value} 列`:`${value} / row`)}</small>
   </div>
   <div className="board-columns-presets" role="group" aria-label={isZh?'快捷列数':'Preset columns'}>
    <button type="button" className={value===null?'is-active':undefined} aria-pressed={value===null} onClick={()=>{onChange(null);setOpen(false)}}>Auto</button>
    {BOARD_COLUMN_PRESETS.map(n=><button key={n} type="button" className={value===n?'is-active':undefined} aria-pressed={value===n} onClick={()=>{onChange(n);setOpen(false)}}>{n}</button>)}
   </div>
   <form className="board-columns-input-row" onSubmit={event=>{event.preventDefault();commitDraft(draft)}}>
    <input
     ref={inputRef}
     type="text"
     inputMode="text"
     data-board-columns-input="true"
     aria-invalid={error||undefined}
     aria-label={isZh?'输入列数或 Auto':'Enter columns or Auto'}
     placeholder={isZh?'输入 1-8 或 Auto':'Type 1-8 or Auto'}
     value={draft}
     onFocus={event=>event.currentTarget.select()}
     onChange={event=>{setDraft(event.target.value);if(error)setError(false)}}
    />
    <button type="submit">{isZh?'应用':'Apply'}</button>
   </form>
   {error&&<p className="board-columns-error" role="alert">{isZh?'请输入 1–8 的整数，或填写 Auto':'Enter an integer 1–8 or Auto'}</p>}
  </div>}
 </div>
}

export function ChannelViewSwitch({value,onChange}:{value:ChannelFeedView;onChange:(value:ChannelFeedView)=>void}){
 const viewSwitch=useRef<HTMLDivElement>(null)
 useSelectionMotion(viewSwitch,'[aria-pressed="true"]',value)
 return <div ref={viewSwitch} className="channel-view-switch" data-active-view={value} role="group" aria-label={uiText('Channel display')}>
  <button type="button" aria-label={uiText('Channel view')} title={uiText('Channel view')} aria-pressed={value==='conversation'} onClick={()=>onChange('conversation')}><Icon name="comment-discussion"/><span className="channel-view-label">{uiText('Channel')}</span></button>
  <button type="button" aria-label={uiText('Board view')} title={uiText('Board view')} aria-pressed={value==='board'} onClick={()=>onChange('board')}><Icon name="layout"/><span className="channel-view-label">{uiText('Board')}</span></button>
  <button type="button" aria-label={uiText('Posts view')} title={uiText('Posts view')} aria-pressed={value==='posts'} onClick={()=>onChange('posts')}><Icon name="list-flat"/><span className="channel-view-label">{uiText('Posts')}</span></button>
 </div>
}

export function ChannelPostFeed({posts,sourceAvatar,columns=null,onOpen,onAuthor,onChanged}:{posts:readonly ChannelPost[];sourceAvatar?:ChannelView['avatar'];columns?:number|null;onOpen:(post:ChannelPost)=>void;onAuthor:(id:string)=>void;onChanged:(id:string,post:ChannelPost|null)=>void}){
 useI18n()
 const shown=useMemo(()=>newestPosts(posts),[posts]),grid=useRef<HTMLDivElement>(null),spanCache=useRef(new WeakMap<HTMLElement,number>())
 const observerRef=useRef<ResizeObserver|null>(null),observedCardsRef=useRef<Set<HTMLElement>>(new Set())
 const callbacksRef=useRef({onOpen,onAuthor,onChanged});callbacksRef.current={onOpen,onAuthor,onChanged}
 const handleOpen=useCallback((post:ChannelPost)=>callbacksRef.current.onOpen(post),[])
 const handleAuthor=useCallback((sourceId:string)=>callbacksRef.current.onAuthor(sourceId),[])
 const handleChanged=useCallback((id:string,post:ChannelPost|null)=>callbacksRef.current.onChanged(id,post),[])

 // Persistent single ResizeObserver + rAF-coalesced DOM writes across the feed's lifetime.
 useLayoutEffect(()=>{
  const cache=spanCache.current
  const observed=observedCardsRef.current
  const pendingSpans=new Map<HTMLElement,number>()
  let rafId=0
  const flush=()=>{
   rafId=0
   for(const [card,span] of pendingSpans){
    if(!card.isConnected)continue
    const row=card.parentElement
    if(!row||cache.get(card)===span)continue
    cache.set(card,span)
    row.style.gridRowEnd='span '+span
   }
   pendingSpans.clear()
  }
  const observer=new ResizeObserver(entries=>{
   for(const entry of entries){
    const card=entry.target as HTMLElement
    const height=entry.borderBoxSize?.[0]?.blockSize??entry.contentRect.height
    const span=Math.ceil(height+16)
    if(cache.get(card)!==span)pendingSpans.set(card,span)
   }
   if(pendingSpans.size>0&&rafId===0){
    rafId=requestAnimationFrame(flush)
   }
  })
  observerRef.current=observer
  return()=>{
   if(rafId!==0)cancelAnimationFrame(rafId)
   pendingSpans.clear()
   observer.disconnect()
   observed.clear()
   observerRef.current=null
  }
 },[])

 // Row-first masonry keeps chronological DOM/keyboard order; re-measure synchronously on new mounts or column count change.
 const prevColumnsRef=useRef<number|null>(columns)
 useLayoutEffect(()=>{
  const root=grid.current,observer=observerRef.current
  if(!root||!observer)return
  const columnsChanged=prevColumnsRef.current!==columns
  prevColumnsRef.current=columns
  const cache=spanCache.current,observed=observedCardsRef.current
  for(const prev of observed){
   if(!prev.isConnected){
    observer.unobserve(prev)
    observed.delete(prev)
   }
  }
  const measureTargets:HTMLElement[]=[]
  for(const card of root.querySelectorAll<HTMLElement>('.channel-post-content')){
   if(!observed.has(card)){
    observed.add(card)
    observer.observe(card)
    if(!cache.has(card))measureTargets.push(card)
   }else if(columnsChanged){
    measureTargets.push(card)
   }
  }
  if(!measureTargets.length)return
  const updates:{row:HTMLElement;card:HTMLElement;span:number}[]=[]
  for(const card of measureTargets){
   const row=card.parentElement
   if(!row)continue
   const span=Math.ceil(card.offsetHeight+16)
   updates.push({row,card,span})
  }
  for(const {row,card,span} of updates){
   cache.set(card,span)
   row.style.gridRowEnd='span '+span
  }
 },[shown,columns])

 return <div className="channel-post-browser">
  <div
   ref={grid}
   className="channel-post-grid"
   data-custom-columns={columns?String(columns):undefined}
   style={columns?({'--board-columns':String(columns)} as CSSProperties):undefined}
   role="list"
   aria-label={uiText('Board')}
  >
   {shown.map(post=><ChannelPostCard key={post.id} post={post} sourceAvatar={sourceAvatar} onOpenPost={handleOpen} onAuthor={handleAuthor} onChangedPost={handleChanged}/>)}
  </div>
 </div>
}

const ChannelPostCard=memo(function ChannelPostCard({post,sourceAvatar,onOpenPost,onAuthor,onChangedPost}:{post:ChannelPost;sourceAvatar?:ChannelView['avatar'];onOpenPost:(post:ChannelPost)=>void;onAuthor:(sourceId:string)=>void;onChangedPost:(id:string,post:ChannelPost|null)=>void}){
 const photos=postPhotos(post),cover=photos[0],text=postExcerpt(post.body,post.title),author=formatChannelAuthor(post.plugin,post.authorName||post.sourceName),identity=post.sourceAvatar??sourceAvatar,heading=post.title||(cover?text:''),date=new Date(post.publishedAt)
 const redditCommunity=post.plugin==='reddit'&&post.sourceName?formatChannelAuthor('reddit',post.sourceName):undefined
 const rawRedditAuthor=post.plugin==='reddit'?post.authorName?.trim():undefined
 const boardAuthor=rawRedditAuthor?(/^(?:u|r)\//i.test(rawRedditAuthor)?rawRedditAuthor:`u/${rawRedditAuthor}`):author
 const boardTimeLabel=date.toDateString()===new Date().toDateString()?formatMessageClock(post.publishedAt):formatShortMonthDay(date)
 const textOnly=!cover
 const showTextHeading=textOnly&&Boolean(post.title&&text&&post.title.trim()!==text.trim())
 const handleChanged=useCallback((value:ChannelPost|null)=>onChangedPost(post.id,value),[onChangedPost,post.id])
 return <article className={`channel-post-card${textOnly?' is-text-only':''}`} role="listitem" data-text-only={textOnly?'true':undefined} data-news-id={post.id} data-platform={post.plugin} data-source-key={post.plugin+':'+post.sourceId}>
  <div className="channel-post-content"><button type="button" className="channel-post-open" onClick={()=>onOpenPost(post)} aria-label={uiText('Open post from {0}: {1}',[boardAuthor,post.title||text.slice(0,90)||uiText('Photos')])}>
   <div className={'channel-post-cover'+(cover?'':' is-text')}>
    {cover?<ChannelImage channelId={post.channelId} postId={post.id} mediaId={cover.id} alt={cover.name}/>:<div className="channel-post-text">{redditCommunity&&<span className="channel-post-subreddit-pill">{redditCommunity}</span>}{showTextHeading&&<h3>{post.title}</h3>}<p>{text||post.title}</p></div>}
    {cover&&post.plugin==='youtube'&&<span className="channel-post-play" aria-hidden="true"><Icon name="play"/></span>}
    {photos.length>1&&<span className="channel-post-album" aria-label={uiText('{0} photos',[photos.length])}><Icon name="files"/>{photos.length}</span>}
    {post.saved&&<span className="channel-post-saved" title={uiText('Saved')} aria-label={uiText('Saved')}><Icon name="bookmark"/></span>}
   </div>
   {cover&&(heading||redditCommunity)&&<div className="channel-post-details">{redditCommunity&&<span className="channel-post-subreddit-pill">{redditCommunity}</span>}{heading&&<h3>{heading}</h3>}</div>}
  </button>
  <button type="button" className="channel-post-author" aria-label={uiText('Author information {0}',[boardAuthor])} onClick={()=>onAuthor(post.sourceId)}><span className="channel-author-avatar">{post.plugin!=='telegram'&&post.avatarMediaId?<ChannelImage channelId={post.channelId} postId={post.id} mediaId={post.avatarMediaId} alt="" maxEdge={96} fallback={<ChannelAvatar social kind={post.plugin} avatar={identity?.sourceId===post.sourceId?identity:undefined} name={boardAuthor}/>}/>:<ChannelAvatar social kind={post.plugin} avatar={identity?.sourceId===post.sourceId?identity:undefined} name={boardAuthor}/>}</span><span className="channel-post-author-name">{boardAuthor}</span><time className="channel-post-board-time" dateTime={date.toISOString()} title={formatMessageDateTime(post.publishedAt,true)}>{boardTimeLabel}</time></button>
  <div className="channel-post-meta"><span>{channelPlatform(post.plugin)}</span><time dateTime={date.toISOString()} title={formatMessageDateTime(post.publishedAt,true)}>{formatShortMonthDay(date)}</time></div><span className="reply-seen-marker" data-channel-read={post.id} aria-hidden="true"/><ChannelPostActions post={post} onChanged={handleChanged} onAuthor={onAuthor}/>
  </div>
 </article>
},(prev,next)=>prev.post===next.post&&prev.sourceAvatar?.sourceId===next.sourceAvatar?.sourceId&&prev.sourceAvatar?.sha256===next.sourceAvatar?.sha256&&prev.onOpenPost===next.onOpenPost&&prev.onAuthor===next.onAuthor&&prev.onChangedPost===next.onChangedPost)
