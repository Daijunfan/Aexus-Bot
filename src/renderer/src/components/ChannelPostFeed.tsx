import {formatMessageDateTime,formatShortMonthDay} from '../message-time'
import {memo,useCallback,useLayoutEffect,useMemo,useRef} from 'react'
import type {ChannelPost,ChannelView} from '../../../shared/channels'
import {translate as uiText,useI18n} from '../i18n'
import {ChannelAvatar,channelPlatform,formatChannelAuthor} from './ChannelAvatar'
import {ChannelImage} from './ChannelNewsCard'
import {newestPosts,postExcerpt,postPhotos,type ChannelFeedView} from './channel-post-model'
import {Icon} from './Icon'
import {ChannelPostActions} from './ChannelPostActions'
import '../styles/channel-posts.css'

export function ChannelViewSwitch({value,onChange}:{value:ChannelFeedView;onChange:(value:ChannelFeedView)=>void}){
 return <div className="channel-view-switch" data-active-view={value} role="group" aria-label={uiText('Channel display')}>
  <button type="button" aria-label={uiText('Channel view')} title={uiText('Channel view')} aria-pressed={value==='conversation'} onClick={()=>onChange('conversation')}><Icon name="comment-discussion"/><span>{uiText('Channel')}</span></button>
  <button type="button" aria-label={uiText('Board view')} title={uiText('Board view')} aria-pressed={value==='board'} onClick={()=>onChange('board')}><Icon name="layout"/><span>{uiText('Board')}</span></button>
  <button type="button" aria-label={uiText('Posts view')} aria-pressed={value==='posts'} onClick={()=>onChange('posts')}><Icon name="list-flat"/><span>{uiText('Posts')}</span></button>
 </div>
}

export function ChannelPostFeed({posts,sourceAvatar,onOpen,onAuthor,onChanged}:{posts:readonly ChannelPost[];sourceAvatar?:ChannelView['avatar'];onOpen:(post:ChannelPost)=>void;onAuthor:(id:string)=>void;onChanged:(id:string,post:ChannelPost|null)=>void}){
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
  const scroller=grid.current?.closest('.channel-feed')
  const reflow=()=>{
   cancelAnimationFrame(rafId)
   for(const card of observed)pendingSpans.set(card,Math.ceil(card.offsetHeight+16))
   flush()
  }
  scroller?.addEventListener('channel:zoom',reflow)
  observerRef.current=observer
  return()=>{
   scroller?.removeEventListener('channel:zoom',reflow)
   if(rafId!==0)cancelAnimationFrame(rafId)
   pendingSpans.clear()
   observer.disconnect()
   observed.clear()
   observerRef.current=null
  }
 },[])

 // Row-first masonry keeps chronological DOM/keyboard order; only measure newly mounted cards synchronously.
 useLayoutEffect(()=>{
  const root=grid.current,observer=observerRef.current
  if(!root||!observer)return
  const cache=spanCache.current,observed=observedCardsRef.current
  for(const prev of observed){
   if(!prev.isConnected){
    observer.unobserve(prev)
    observed.delete(prev)
   }
  }
  const newCards:HTMLElement[]=[]
  for(const card of root.querySelectorAll<HTMLElement>('.channel-post-content')){
   if(!observed.has(card)){
    observed.add(card)
    observer.observe(card)
    if(!cache.has(card))newCards.push(card)
   }
  }
  if(!newCards.length)return
  const updates:{row:HTMLElement;card:HTMLElement;span:number}[]=[]
  // Single read-pass on newly mounted cards only; existing cards trigger 0 getBoundingClientRect() reflows.
  for(const card of newCards){
   const row=card.parentElement
   if(!row)continue
   const span=Math.ceil(card.offsetHeight+16)
   updates.push({row,card,span})
  }
  for(const {row,card,span} of updates){
   cache.set(card,span)
   row.style.gridRowEnd='span '+span
  }
 },[shown])

 return <div className="channel-post-browser">
  <div ref={grid} className="channel-post-grid" role="list" aria-label={uiText('Board')}>
   {shown.map(post=><ChannelPostCard key={post.id} post={post} sourceAvatar={sourceAvatar} onOpenPost={handleOpen} onAuthor={handleAuthor} onChangedPost={handleChanged}/>)}
  </div>
 </div>
}

const ChannelPostCard=memo(function ChannelPostCard({post,sourceAvatar,onOpenPost,onAuthor,onChangedPost}:{post:ChannelPost;sourceAvatar?:ChannelView['avatar'];onOpenPost:(post:ChannelPost)=>void;onAuthor:(sourceId:string)=>void;onChangedPost:(id:string,post:ChannelPost|null)=>void}){
 const photos=postPhotos(post),cover=photos[0],text=postExcerpt(post.body),author=formatChannelAuthor(post.plugin,post.authorName||post.sourceName),identity=post.sourceAvatar??sourceAvatar,heading=post.title||(cover?text:''),date=new Date(post.publishedAt)
 const handleChanged=useCallback((value:ChannelPost|null)=>onChangedPost(post.id,value),[onChangedPost,post.id])
 return <article className="channel-post-card" role="listitem" data-news-id={post.id} data-platform={post.plugin} data-source-key={post.plugin+':'+post.sourceId}>
  <div className="channel-post-content"><button type="button" className="channel-post-open" onClick={()=>onOpenPost(post)} aria-label={uiText('Open post from {0}: {1}',[author,post.title||text.slice(0,90)||uiText('Photos')])}>
   <div className={'channel-post-cover'+(cover?'':' is-text')}>
    {cover?<ChannelImage channelId={post.channelId} postId={post.id} mediaId={cover.id} alt={cover.name}/>:<div className="channel-post-text"><p>{text||post.title}</p></div>}
    {cover&&post.plugin==='youtube'&&<span className="channel-post-play" aria-hidden="true"><Icon name="play"/></span>}
    {photos.length>1&&<span className="channel-post-album" aria-label={uiText('{0} photos',[photos.length])}><Icon name="files"/>{photos.length}</span>}
    {post.saved&&<span className="channel-post-saved" title={uiText('Saved')} aria-label={uiText('Saved')}><Icon name="bookmark"/></span>}
   </div>
   {cover&&heading&&<div className="channel-post-details"><h3>{heading}</h3></div>}
  </button>
  <button type="button" className="channel-post-author" aria-label={uiText('Author information {0}',[author])} onClick={()=>onAuthor(post.sourceId)}><span className="channel-author-avatar">{post.plugin!=='telegram'&&post.avatarMediaId?<ChannelImage channelId={post.channelId} postId={post.id} mediaId={post.avatarMediaId} alt="" maxEdge={96}/>:<ChannelAvatar social kind={post.plugin} avatar={identity?.sourceId===post.sourceId?identity:undefined} name={author}/>}</span><span>{author}</span></button>
  <div className="channel-post-meta"><span>{channelPlatform(post.plugin)}</span><time dateTime={date.toISOString()} title={formatMessageDateTime(post.publishedAt,true)}>{formatShortMonthDay(date)}</time></div><span className="reply-seen-marker" data-channel-read={post.id} aria-hidden="true"/><ChannelPostActions post={post} onChanged={handleChanged} onAuthor={onAuthor}/>
  </div>
 </article>
},(prev,next)=>prev.post===next.post&&prev.sourceAvatar?.sourceId===next.sourceAvatar?.sourceId&&prev.sourceAvatar?.sha256===next.sourceAvatar?.sha256&&prev.onOpenPost===next.onOpenPost&&prev.onAuthor===next.onAuthor&&prev.onChangedPost===next.onChangedPost)
