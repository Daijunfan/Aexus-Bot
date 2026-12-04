import {memo,useCallback,useEffect,useRef,type RefObject} from 'react'
import {MessageViewport,type MessageViewportHandle} from '../chat/MessageViewport'
import type {ChannelPost,ChannelStorage,ChannelView} from '../../../shared/channels'
import {ChannelNewsCard} from './ChannelNewsCard'
import {translate as uiText} from '../i18n'

const ALWAYS_FALSE=()=>false
const NOOP=()=>{}

/** One refresh has a stable cursor; arriving items never reshuffle a reader's current scroll. */
export const ChannelPostsTimeline=memo(function ChannelPostsTimeline({posts,channelKind,scrollRef,viewportRef,contentScale=1,sourceAvatar,channelStorage,loading,canLoadMore,onMore,onRefresh,onChanged,onAuthor}:{posts:ChannelPost[];channelKind?:ChannelView['kind'];scrollRef:RefObject<HTMLDivElement|null>;viewportRef?:RefObject<MessageViewportHandle|null>;contentScale?:number;sourceAvatar?:ChannelView['avatar'];channelStorage?:ChannelStorage;loading:boolean;canLoadMore:boolean;onMore:()=>void;onRefresh:()=>void;onChanged:(id:string,post:ChannelPost|null)=>void;onAuthor:(id:string)=>void}){
 const internalViewport=useRef<MessageViewportHandle|null>(null)
 const viewport=viewportRef??internalViewport
 const sentinel=useRef<HTMLDivElement>(null),touch=useRef<number|null>(null)
 const onMoreRef=useRef(onMore);onMoreRef.current=onMore
 const onChangedRef=useRef(onChanged);onChangedRef.current=onChanged
 const changedHandlers=useRef(new Map<string,(value:ChannelPost|null)=>void>())
 const getChangedHandler=useCallback((id:string)=>{
  let fn=changedHandlers.current.get(id)
  if(!fn){
   if(changedHandlers.current.size>600)changedHandlers.current.clear()
   fn=(value:ChannelPost|null)=>onChangedRef.current(id,value)
   changedHandlers.current.set(id,fn)
  }
  return fn
 },[])
 useEffect(()=>{if(!posts.length)changedHandlers.current.clear()},[posts.length])
 useEffect(()=>{const node=sentinel.current;if(!node||loading||!canLoadMore)return;const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting))onMoreRef.current()},{rootMargin:'500px'});observer.observe(node);return()=>observer.disconnect()},[loading,canLoadMore,posts.length])
 const renderPost=useCallback((post:ChannelPost)=>{
  return <div className="channel-posts-item" data-chat-item={post.id} key={post.id}><ChannelNewsCard postMode post={post} sourceAvatar={sourceAvatar} channelStorage={channelStorage} inPlatformChannel={channelKind===post.plugin} onChanged={getChangedHandler(post.id)} onAuthor={onAuthor}/><span className="reply-seen-marker" data-channel-read={post.id} aria-hidden="true"/></div>
 },[channelKind,sourceAvatar,channelStorage,getChangedHandler,onAuthor])
 return <div className="channel-posts-timeline" onTouchStart={event=>{const scroll=event.currentTarget.parentElement;touch.current=event.touches.length===1&&scroll&&scroll.scrollTop<5?event.touches[0].clientY:null}} onTouchCancel={()=>{touch.current=null}} onTouchEnd={event=>{if(touch.current!==null&&!loading&&event.changedTouches[0].clientY-touch.current>75)onRefresh();touch.current=null}}>
  <MessageViewport items={posts} scrollRef={scrollRef} apiRef={viewport} enabled contentScale={contentScale} renderAllBelow={24} following={ALWAYS_FALSE} onProgrammaticScroll={NOOP} renderItem={renderPost}/>
  <div ref={sentinel} className="channel-posts-sentinel">{loading?<span>{uiText('Loading…')}</span>:canLoadMore?<button onClick={onMore}>{uiText('Load more posts')}</button>:posts.length>0?<span>{uiText('You are all caught up.')}</span>:null}</div>
 </div>
})
