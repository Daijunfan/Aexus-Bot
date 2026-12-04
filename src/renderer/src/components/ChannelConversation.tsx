import {useReadAtBottom} from '../chat/useReplyRead'
import {readingPosition,useReadingPosition} from '../chat/useReadingPosition'
import {ChannelAdminDialog} from './ChannelAdminDialog'
import {useCatalog} from './useCatalog'
import type {SocialElement} from '../../../shared/message-categories'
import {Fragment,lazy,memo,Suspense,useCallback,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import type {ChannelPost,ChannelView,ChannelAcknowledgment} from '../../../shared/channels'
import type {MessageQuote} from '../../../shared/message-quotes'
import type {Store} from '../../../shared/types'
import {api} from '../api'
import {interfaceLanguage,translate as uiText,useI18n} from '../i18n'
import {openChannelFolderInLibrary} from '../library/openChannelInLibrary'
import {MessageDate} from '../chat/MessageActions'
import {MessageViewport,type MessageViewportHandle} from '../chat/MessageViewport'
import {FloatingScrollDate} from '../chat/FloatingScrollDate'
import {UnreadDivider} from '../chat/UnreadDivider'
import {useChannelPosts} from './useChannels'
import {useChannelReading} from './useChannelReading'
import {useMessengerActions,useMessengerMeta,useMessengerUI} from './useMessenger'
import {ChannelAvatar,ChannelSocialContext,channelPlatform,formatChannelAuthor} from './ChannelAvatar'
import {QuoteSelection} from '../chat/QuoteSelection'
import {useChatTargetJump,useIsMessageSurfaceVisible} from '../chat/Chat'
import {isSurfaceNodeActive,useMessageSurfaceState} from '../chat/useMessageSurfaceVisible'
import {useChannelKeyboardTriage} from '../chat/useChannelKeyboardTriage'
import {highlightQuote} from '../chat/quoteTextRange'
import {ChannelNewsCard} from './ChannelNewsCard'
import {BoardColumnsControl,ChannelPostFeed,ChannelViewSwitch} from './ChannelPostFeed'
import {ChannelSourceTabs} from './ChannelSourceTabs'
import {ChannelProfileDialog} from './ChannelProfileDialog'
import {ChannelPostsTimeline} from './ChannelPostsTimeline'
import {ChannelPostDetail} from './ChannelPostDetail'
import {postPhotos,type ChannelFeedView} from './channel-post-model'
import {ChannelSourcesDialog} from './ChannelSourcesDialog'
import {Icon} from './Icon'
import {MessageMenu} from './MessageMenu'
import {hasVisibleModalDialog} from './TeamViews'
import {usePostsZoom} from './usePostsZoom'
import {playMessageMotion} from '../chat/surfaceMotion'
import {handleTelegramRippleClick,handleTelegramRipplePointerDown} from '../chat/telegramRipple'
import {registerHubContextActions,recordHubHistoryLocation} from '../navigation/hubActivityStore'
import {isImeComposing} from '../utils/clientPlatform'
import '../styles/channel-discussion.css'
import '../styles/group-message-layout.css'
import '../styles/channels.css'
import '../styles/channel-posts.css'
import '../styles/channel-reader-toolbar.css'

const compactCount=(count:number)=>count>=1000?`${(count/1000).toFixed(count>=10000?0:1).replace(/\.0$/,'')}K`:String(count)
const CHANNEL_VIRTUALIZE_THRESHOLD=24
const X_THREAD_MAX_GAP_MS=3*60*1000
type XThreadPost=ChannelPost&{threadId?:string;conversationId?:string;inReplyToId?:string;replyToId?:string;inReplyToExternalId?:string}
const isXThreadPair=(earlier:ChannelPost,later:ChannelPost)=>{
 if(earlier.plugin!=='x'||later.plugin!=='x'||earlier.sourceId!==later.sourceId)return false
 const a=earlier as XThreadPost,b=later as XThreadPost
 if(b.inReplyToId&&b.inReplyToId===a.externalId)return true
 if(b.replyToId&&b.replyToId===a.externalId)return true
 if(b.inReplyToExternalId&&b.inReplyToExternalId===a.externalId)return true
 if(a.threadId&&b.threadId&&a.threadId===b.threadId)return true
 if(a.conversationId&&b.conversationId&&a.conversationId===b.conversationId)return true
 return Math.abs(later.publishedAt-earlier.publishedAt)<=X_THREAD_MAX_GAP_MS
}
const StorageMigrationModal=lazy(()=>import('./StorageMigrationModal').then(m=>({default:m.StorageMigrationModal})))

export const ChannelConversation=memo(function ChannelConversation({channel,store,onBack,sourceId}:{channel:ChannelView;store:Store;onBack:()=>void;sourceId?:string}){
 useI18n()
 const isZh=interfaceLanguage()==='zh-CN'
 const [profile,setProfile]=useState<{sourceId?:string}|null>(null),[refreshing,setRefreshing]=useState(false),[accessOpen,setAccessOpen]=useState<{sourceId?:string}|null>(null),[detailId,setDetailId]=useState<string|null>(null),[contextDrawer,setContextDrawer]=useState<{id:string;quote?:MessageQuote}|null>(null),[migrating,setMigrating]=useState(false)
 const [options,setOptions]=useState<{x:number;y:number}|null>(null),optionsButton=useRef<HTMLButtonElement>(null),header=useRef<HTMLDivElement>(null),keepHeaderReading=useRef<()=>boolean>(()=>false),lastHeaderHeight=useRef<number|null>(null)
 const sharedSocial=useContext(ChannelSocialContext)
 const localSocial=useCatalog<SocialElement>('messenger.social',!sharedSocial,event=>event.channel==='channel:changed',80,{includeDisabled:true})
 const social=sharedSocial?.value??localSocial.value,sourcesReady=sharedSocial?.ready??localSocial.ready
 const source=sourceId?social.find(item=>item.id===sourceId):undefined,title=source?.name??channel.name,displayKind=source?.platform??channel.kind,displayAvatar=sourceId?source?.avatar:channel.avatar
 useEffect(()=>{if(source&&source.channelId!==channel.id)void api.call('view.open',{kind:'news',channelId:source.channelId,sourceId:source.id})},[source?.channelId,channel.id])
 const messengerActions=useMessengerActions()!,messengerUI=useMessengerUI()!,messengerMeta=useMessengerMeta()!
 const [input,setInput]=useState(''),[query,setQuery]=useState(''),[searching,setSearching]=useState(false),[saved,setSaved]=useState(false),[manager,setManager]=useState<{sourceId?:string}|null>(null),[revealed,setRevealed]=useState<ChannelPost|null>(null),[jumpError,setJumpError]=useState(''),[away,setAway]=useState(false),[markingLatest,setMarkingLatest]=useState(false),[latestError,setLatestError]=useState('')
 const latestSequence=useRef(0),scrollRaf=useRef(0),progressTrack=useRef<HTMLDivElement>(null),progressFill=useRef<HTMLSpanElement>(null)
 const sectionRef=useRef<HTMLElement>(null),search=useRef<HTMLInputElement>(null),feed=useRef<HTMLDivElement>(null),viewport=useRef<MessageViewportHandle|null>(null),postsViewport=useRef<MessageViewportHandle|null>(null),following=useRef(true),positioned=useRef(false),jumping=useRef(false),jumpSequence=useRef(0),revealController=useRef<AbortController|null>(null),jumpHighlightCleanupRef=useRef<(()=>void)|null>(null),unreadAnchorRef=useRef<string|null>(null),unreadAnchorTimerRef=useRef<ReturnType<typeof setTimeout>|null>(null)
 const surfaceVisible=useIsMessageSurfaceVisible(feed),{visible:viewSurfaceVisible,activationEpoch:viewActivationEpoch}=useMessageSurfaceState(sectionRef),viewSurfaceVisibleRef=useRef(viewSurfaceVisible);viewSurfaceVisibleRef.current=viewSurfaceVisible
 const closeSearch=()=>{setSearching(false);setInput('');setQuery('')}
 const [readPositioned,setReadPositioned]=useState(false),[unreadBoundary,setUnreadBoundary]=useState<string|null>(null),earlierRequested=useRef(false)
 const feedKey=sourceId?'source:'+sourceId:'channel:'+channel.id,savedView=messengerUI.channelViews[feedKey]
 const [view,setView]=useState<ChannelFeedView>(savedView?.view??'conversation'),[selectedSources,setSelectedSources]=useState<string[]>(savedView?.sourceIds??(sourceId?[sourceId]:[])),[previousSources,setPreviousSources]=useState<string[]>(savedView?.previousSourceIds??[]),viewRef=useRef<ChannelFeedView>(savedView?.view??'conversation')
 const currentZoomScale=savedView?.viewScales?.[view]??savedView?.postsScale??1
 const boardColumns=savedView?.boardColumns??null
 const changeBoardColumns=useCallback((next:number|null)=>{messengerActions.rememberChannelView(feedKey,{boardColumns:next})},[feedKey,messengerActions])
 const availableSources=useMemo(()=>social.filter(item=>item.channelId===channel.id&&(item.enabled||item.id===sourceId)),[social,channel.id,sourceId]),selectedSourceId=selectedSources.length===1?selectedSources[0]:undefined
 const current=channel,history=useChannelPosts(channel.id,query,saved,feed,selectedSources),conversation='channel:'+channel.id,filtered=!!query||saved,filteredRef=useRef(filtered);filteredRef.current=filtered
 useChatTargetJump(conversation,feed)
 const timeline=useMemo(()=>[...history.posts,...(revealed&&!history.posts.some(post=>post.id===revealed.id)?[revealed]:[])].map(post=>({id:post.id,time:post.publishedAt,post})).sort((a,b)=>a.time-b.time||(a.id<b.id?-1:a.id>b.id?1:0)),[history.posts,revealed])
 const postsTimelineItems=useMemo(()=>!revealed||history.posts.some(post=>post.id===revealed.id)?history.posts:[...history.posts,revealed].sort((a,b)=>b.publishedAt-a.publishedAt||(a.id<b.id?1:a.id>b.id?-1:0)),[history.posts,revealed])
 const hasFeedContent=view==='conversation'?timeline.length>0:postsTimelineItems.length>0
 const zoom=usePostsZoom(feed,hasFeedContent,feedKey+':'+view,currentZoomScale,{
  maxBaseWidth:view==='conversation'?(channel.kind==='x'?660:740):view==='posts'?(channel.kind==='x'?660:760):undefined,
  onSave:scale=>messengerActions.rememberChannelView(feedKey,{viewScales:{[view]:scale}}),
  onStart:()=>{if(feed.current?.querySelector('[data-chat-item], [data-news-id]')){takeReadingControl();following.current=false}},
  onEnd:()=>{
   const area=feed.current;if(!area)return
   const gap=Math.max(0,area.scrollHeight-area.clientHeight)-area.scrollTop
   if(view==='conversation'&&positioned.current)following.current=gap<5
   setAway(gap>80)
   readingMemory.remember()
  },
 })
 const clearUnreadAnchor=useCallback(()=>{
  unreadAnchorRef.current=null
  if(unreadAnchorTimerRef.current!==null){clearTimeout(unreadAnchorTimerRef.current);unreadAnchorTimerRef.current=null}
 },[])
 const alignToUnreadAnchor=useCallback((targetId:string)=>{
  const el=feed.current;if(!el)return false
  const marker=el.querySelector<HTMLElement>(`[data-channel-unread="${CSS.escape(targetId)}"]`)
  const row=el.querySelector<HTMLElement>(`[data-chat-item="${CSS.escape(targetId)}"]`)
  const previous=marker?marker.previousElementSibling:null
  const node=previous?.matches('.message-date')?previous:marker||row
  if(!node)return false
  following.current=false
  const scale=el.offsetHeight?el.getBoundingClientRect().height/el.offsetHeight:1
  const overlap=(header.current?Math.max(0,header.current.getBoundingClientRect().bottom-el.getBoundingClientRect().top)/scale:0)+16
  const maxScroll=Math.max(0,el.scrollHeight-el.clientHeight)
  el.scrollTop=Math.min(maxScroll,Math.max(0,el.scrollTop+(node.getBoundingClientRect().top-el.getBoundingClientRect().top)/scale-overlap))
  setAway(el.scrollHeight-el.clientHeight-el.scrollTop>80)
  return true
 },[])
 const fitHeader=useCallback((measuredHeight?:number)=>{
  const node=header.current;if(!node)return
  const height=measuredHeight!==undefined&&measuredHeight>0?Math.round(measuredHeight):node.offsetHeight
  if(lastHeaderHeight.current===height)return
  const prevHeight=lastHeaderHeight.current
  lastHeaderHeight.current=height
  const area=feed.current,top=area?.scrollTop??0,oldHeight=prevHeight??(parseFloat(node.parentElement?.style.getPropertyValue('--channel-header-height')||'0')||0),floating=area?node.getBoundingClientRect().bottom>area.getBoundingClientRect().top+1:false,preserve=floating&&prevHeight!==null&&top>oldHeight&&keepHeaderReading.current()
  node.parentElement?.style.setProperty('--channel-header-height',height+'px')
  if(unreadAnchorRef.current&&viewRef.current==='conversation'&&!filteredRef.current&&!jumping.current){
   alignToUnreadAnchor(unreadAnchorRef.current)
  }else if(area&&preserve)area.scrollTop=top+height-oldHeight
 },[alignToUnreadAnchor])
 const documentAlbums=useMemo(()=>{const albums=new Map<string,ChannelPost[]>();for(const entry of timeline){const post=entry.post;if(post?.telegram?.groupId&&post.files?.length){const key=post.sourceId+'/'+post.telegram.groupId;albums.set(key,[...(albums.get(key)??[]),post])}}for(const posts of albums.values())posts.sort((a,b)=>a.externalId.localeCompare(b.externalId,undefined,{numeric:true}));return albums},[timeline])
 const displayedTimeline=useMemo(()=>timeline.filter(entry=>!entry.post?.telegram?.groupId||!entry.post.files?.length||documentAlbums.get(entry.post.sourceId+'/'+entry.post.telegram.groupId)?.[0].id===entry.id),[timeline,documentAlbums]),displayedTimelineRef=useRef(displayedTimeline);displayedTimelineRef.current=displayedTimeline
 const postItems=useMemo(()=>timeline.flatMap(entry=>entry.post?[entry.post]:[]),[timeline])
 const timelineIds=useMemo(()=>timeline.map(entry=>entry.id),[timeline])
 const modalBlocked=!!(detailId||contextDrawer||profile||manager||accessOpen||options||messengerUI.library||messengerUI.forward||messengerUI.replyTarget)
 const changed=useCallback((id:string,post:ChannelPost|null)=>{history.changed(id,post);setRevealed(previous=>previous?.id===id?post:previous)},[history.changed])
 const handleAuthor=useCallback((id:string)=>setProfile({sourceId:id}),[])
 const changedRef=useRef(changed);changedRef.current=changed
 const changedHandlers=useRef(new Map<string,(post:ChannelPost|null)=>void>())
 useEffect(()=>{changedHandlers.current.clear()},[channel.id])
 const getChangedHandler=useCallback((id:string)=>{
  let fn=changedHandlers.current.get(id)
  if(!fn){
   if(changedHandlers.current.size>600)changedHandlers.current.clear()
   fn=(post:ChannelPost|null)=>changedRef.current(id,post)
   changedHandlers.current.set(id,fn)
  }
  return fn
 },[])
 const triage=useChannelKeyboardTriage({
  feedRef:feed,
  sectionRef,
  channelId:channel.id,
  channelName:channel.name,
  posts:view==='posts'?postsTimelineItems:postItems,
  sessions:store.sessions,
  enabled:viewSurfaceVisible&&!modalBlocked,
  onOpenPost:post=>{if(viewRef.current==='board')setDetailId(post.id);else setContextDrawer({id:post.id})},
  onChanged:changed,
  prepareReply:messengerActions.prepareReply,
 })
 useLayoutEffect(()=>{if(!viewSurfaceVisible){jumpHighlightCleanupRef.current?.();jumpHighlightCleanupRef.current=null;triage.clearFocus();setDetailId(null);setContextDrawer(null);setOptions(null);setAccessOpen(null);setProfile(null);setManager(null)}},[viewSurfaceVisible,triage.clearFocus])
 const reading=useChannelReading(channel.id,feed,timelineIds,(view==='conversation'&&readPositioned||view==='posts'||view==='board'&&!detailId)&&!contextDrawer&&!history.loading&&!filtered&&!searching&&!profile&&!manager&&!accessOpen&&!options&&!messengerUI.library&&!messengerUI.forward&&!messengerUI.replyTarget&&!jumping.current)
 const scopeSources=useMemo(()=>{const ids=new Set(selectedSources);return availableSources.filter(source=>ids.has(source.id))},[availableSources,selectedSources])
 const scopeSummary=selectedSources.length?{unreadCount:scopeSources.reduce((sum,source)=>sum+source.unreadCount,0),firstUnread:scopeSources.find(source=>source.firstUnread&&!timeline.some(entry=>entry.id===source.firstUnread!.id))?.firstUnread??scopeSources.find(source=>source.firstUnread)?.firstUnread}:current
 const firstUnread=timeline.find(entry=>reading.entries.get(entry.id)?.state==='unread')?.id
 const readingScope=view==='conversation'?'timeline':view
 const readingKey=conversation+'/'+readingScope+'/'+JSON.stringify([...selectedSources].sort()),savedReading=useMemo(()=>readingPosition(readingKey),[readingKey,viewActivationEpoch])
 const readingItems=view==='conversation'?timeline:view==='posts'?postsTimelineItems:postItems
 const readingReady=viewSurfaceVisible&&sourcesReady&&!history.loading&&!history.more&&(view!=='conversation'||reading.ready)
 const readingMemory=useReadingPosition({identity:!filtered?readingKey:undefined,initial:savedReading,ready:readingReady,items:readingItems,root:feed,viewport:view==='conversation'?viewport:view==='posts'?postsViewport:undefined,skip:messengerUI.jump?.conversation===conversation,activationEpoch:viewActivationEpoch,anchor:view==='conversation'?'bottom':'top',itemSelector:view==='board'?'[data-news-id]':'[data-chat-item]',itemAttr:view==='board'?'newsId':'chatItem',monotonic:view!=='board',onRestore:value=>{if(view==='conversation'){positioned.current=true;following.current=value;setAway(!value);setUnreadBoundary(firstUnread??null);setReadPositioned(true)}}})
 const rememberReadingNowRef=useRef(readingMemory.rememberNow);rememberReadingNowRef.current=readingMemory.rememberNow
 const readingRestoringRef=useRef(readingMemory.restoring);readingRestoringRef.current=readingMemory.restoring
 // ResizeObserver retains its callback; read the current navigation state without competing with restore/latest.
 keepHeaderReading.current=()=>view==='conversation'&&!filtered&&positioned.current&&!following.current&&!jumping.current&&!earlierRequested.current&&!readingMemory.restoring
 const bottomJumpCancelRef=useRef<(()=>void)|null>(null)
 const cancelBottomJump=useCallback(()=>{bottomJumpCancelRef.current?.();bottomJumpCancelRef.current=null},[])
 const takeReadingControl=()=>{clearUnreadAnchor();cancelBottomJump();readingMemory.cancelRestore();if(view==='conversation'){positioned.current=true;setReadPositioned(true)}}
 const dividerId=unreadBoundary?reading.entries.get(unreadBoundary)?.state==='unread'?unreadBoundary:undefined:!positioned.current?firstUnread:undefined,earlierUnread=!!scopeSummary?.firstUnread&&!timeline.some(entry=>entry.id===scopeSummary.firstUnread!.id)&&(!!history.cursor)
 const earlierCount=Math.max(0,(scopeSummary?.unreadCount??0)-timeline.filter(entry=>reading.entries.get(entry.id)?.state==='unread').length),loadingEarlier=history.more||earlierRequested.current&&!reading.ready
 const chooseSources=(ids:string[],previous=previousSources)=>{clearUnreadAnchor();rememberReadingNowRef.current();latestSequence.current++;setLatestError('');setMarkingLatest(false);triage.clearFocus();setSelectedSources(ids);setPreviousSources(previous);setRevealed(null);setDetailId(null);following.current=!filteredRef.current;positioned.current=false;setReadPositioned(false);setUnreadBoundary(null);messengerActions.rememberChannelView(feedKey,{view,sourceIds:ids,previousSourceIds:previous})}
 const toggleAll=()=>selectedSources.length?chooseSources([],selectedSources):chooseSources(previousSources.filter(id=>availableSources.some(source=>source.id===id)))
 useEffect(()=>{if(sourcesReady&&selectedSources.some(id=>!availableSources.some(source=>source.id===id)))chooseSources(selectedSources.filter(id=>availableSources.some(source=>source.id===id)))},[sourcesReady,availableSources])
 const refreshFeed=async()=>{if(view==='conversation'||refreshing||history.loading)return;setRefreshing(true);try{await history.refresh(true);feed.current?.scrollTo({top:0,behavior:'instant'})}finally{setRefreshing(false)}}
 const syncAway=useCallback(()=>{
  const el=feed.current;if(!el){setAway(false);return}
  const maxScroll=Math.max(0,el.scrollHeight-el.clientHeight)
  const gap=maxScroll-el.scrollTop
  if(viewRef.current==='conversation'&&positioned.current&&!jumping.current&&!unreadAnchorRef.current&&!filteredRef.current)following.current=gap<5
  setAway(gap>80)
 },[])
 const latest=()=>{
  clearUnreadAnchor()
  following.current=true;setAway(false)
  const el=feed.current;if(!el)return
  if(viewport.current?.managed){
   viewport.current.scrollToEnd()
   requestAnimationFrame(()=>{
    if(following.current&&feed.current&&viewRef.current==='conversation'&&!unreadAnchorRef.current&&!filteredRef.current){
     viewport.current?.scrollToEnd()
     feed.current.scrollTop=feed.current.scrollHeight
    }
   })
  }else el.scrollTo({top:el.scrollHeight,behavior:'instant'})
 }
 const jumpToBottom=()=>{
  if(view==='conversation'){void readLatest();return}
  const el=feed.current;if(!el)return
  cancelBottomJump()
  const needsSettle=view==='posts'&&((postsViewport.current?.managed&&postsTimelineItems.length>CHANNEL_VIRTUALIZE_THRESHOLD)||!!historyRef.current.cursor||historyRef.current.more)
  if(needsSettle){
   let raf=0,stopped=false,stable=0,lastHeight=-1
   const started=performance.now()
   const stop=()=>{if(stopped)return;stopped=true;if(raf)cancelAnimationFrame(raf);if(bottomJumpCancelRef.current===stop)bottomJumpCancelRef.current=null}
   bottomJumpCancelRef.current=stop
   const step=()=>{
    raf=0
    if(stopped||!feed.current||viewRef.current!=='posts'){stop();return}
    const area=feed.current
    if(postsViewport.current?.managed)postsViewport.current.scrollToEnd()
    area.scrollTop=area.scrollHeight
    const maxScroll=Math.max(0,area.scrollHeight-area.clientHeight)
    const gap=maxScroll-area.scrollTop
    const busy=historyRef.current.more||historyRef.current.loading
    if(gap<=2&&!busy&&area.scrollHeight===lastHeight){
     stable++
    }else{
     stable=0
     lastHeight=area.scrollHeight
    }
    if(stable>=8||performance.now()-started>1800){
     stop()
     syncAway()
     return
    }
    raf=requestAnimationFrame(step)
   }
   setAway(false)
   step()
  }else{
   el.scrollTo({top:el.scrollHeight,behavior:'smooth'})
   setAway(false)
  }
 }
 const readLatest=async(scroll=true,passive=false,force=false)=>{
  if(scroll)latest()
  if((!force&&(filtered||searching||view!=='conversation'))||markingLatest||history.loading||history.more)return
  const sequence=++latestSequence.current
  setMarkingLatest(true);setLatestError('')
  try{
   const receipt=await api.call<ChannelAcknowledgment>('channel.acknowledge',{id:channel.id,all:true,...(selectedSources.length?{sourceIds:selectedSources}:{})})
   if(!receipt.acknowledged){if(passive)return;throw Error(uiText('Activate this window before marking messages as read.'))}
   if(sequence!==latestSequence.current)return
   setUnreadBoundary(null);reading.refresh()
   // A manual unread reminder is separate from the channel's real unread count.
   if(!await messengerActions.conversations([conversation],{unread:false}) )throw Error(uiText('Could not update the unread reminder. Try again.'))
  }catch(cause){if(sequence===latestSequence.current)setLatestError((cause as Error).message)}
  finally{if(sequence===latestSequence.current)setMarkingLatest(false)}
 }
 const bottomReadError=useReadAtBottom(feed,channel.id+'\n'+view+'\n'+selectedSources.join(','),view==='conversation'&&!filtered&&!searching&&!history.loading&&!history.more&&!profile&&!manager&&!accessOpen&&!options&&!detailId&&!contextDrawer&&!messengerUI.library&&!messengerUI.forward&&!jumping.current&&!!(scopeSummary?.unreadCount||messengerMeta.state.conversations[conversation]?.unread),passive=>readLatest(false,passive))
 const hasInlineError=!!(history.error||reading.error||jumpError||latestError||bottomReadError.error)
 useLayoutEffect(()=>{lastHeaderHeight.current=null;fitHeader()},[fitHeader,channel.id,availableSources.length,searching,earlierUnread,hasInlineError])
 useEffect(()=>{const node=header.current;if(!node)return;const observer=new ResizeObserver(entries=>{const blockSize=entries[0]?.borderBoxSize?.[0]?.blockSize;fitHeader(typeof blockSize==='number'?blockSize:undefined)});observer.observe(node);return()=>observer.disconnect()},[fitHeader])
 const prevFeedScope=useRef<{feedKey:string;view:ChannelFeedView;sources:string}|null>(null)
 useLayoutEffect(()=>{
  const sourcesKey=selectedSources.join(','),prev=prevFeedScope.current
  prevFeedScope.current={feedKey,view,sources:sourcesKey}
  if(!prev||prev.feedKey!==feedKey)return
  if(prev.view===view&&prev.sources===sourcesKey)return
  const node=feed.current;if(!node)return
  const animation=playMessageMotion(node,[{opacity:.78},{opacity:1}],95)
  return()=>animation?.cancel()
 },[feedKey,view,selectedSources])
 const changeView=useCallback((next:ChannelFeedView)=>{
  if(next===viewRef.current)return
  clearUnreadAnchor()
  cancelBottomJump()
  rememberReadingNowRef.current()
  const nextScope=next==='conversation'?'timeline':next
  const nextKey=conversation+'/'+nextScope+'/'+JSON.stringify([...selectedSources].sort())
  if(next!=='conversation'&&(filteredRef.current||!readingPosition(nextKey))&&feed.current){
   feed.current.scrollTop=0
  }
  latestSequence.current++;setLatestError('');setMarkingLatest(false);triage.clearFocus()
  viewRef.current=next;following.current=next==='conversation'&&!filteredRef.current;positioned.current=false;setReadPositioned(false);setUnreadBoundary(null);setView(next);messengerActions.rememberChannelView(feedKey,{view:next,sourceIds:selectedSources,previousSourceIds:previousSources});setAway(false)
 },[clearUnreadAnchor,cancelBottomJump,conversation,triage.clearFocus,feedKey,messengerActions,previousSources,selectedSources])
 useLayoutEffect(()=>{
  const el=feed.current
  if(!el||view==='conversation'||jumping.current||messengerUI.jump?.conversation===conversation)return
  if(filtered||!readingPosition(readingKey)){
   el.scrollTop=0
   const raf=requestAnimationFrame(()=>{
    if(feed.current&&viewRef.current===view&&(filtered||!readingPosition(readingKey)))feed.current.scrollTop=0
   })
   return()=>cancelAnimationFrame(raf)
  }
 },[view,readingKey,filtered,conversation,messengerUI.jump])
 useLayoutEffect(()=>{
  if(!filtered)return
  clearUnreadAnchor()
  following.current=false
  if(feed.current)feed.current.scrollTop=0
  setAway(false)
 },[filtered,query,saved,clearUnreadAnchor])
 useEffect(()=>{const timer=setTimeout(()=>setQuery(input.trim()),180);return()=>clearTimeout(timer)},[input])
 useEffect(()=>{if(searching&&viewSurfaceVisibleRef.current)search.current?.focus()},[searching])

 // Record fine-grained channel location & dynamic Cmd+K context actions when visible
 useEffect(()=>{
  if(!viewSurfaceVisible)return
  recordHubHistoryLocation({
   kind:'chat',
   conversation,
   channelId:channel.id,
   ...(sourceId?{sourceId}:{}),
   title,
  })
 },[viewSurfaceVisible,conversation,channel.id,sourceId,title])

 useEffect(()=>{
  if(!viewSurfaceVisible)return
  const sourceKey='bots-channel:'+channel.id
  return registerHubContextActions(sourceKey,[
   {
    id:sourceKey+':saved',
    title:saved?(isZh?`显示「${title}」全部文章`:`Show all articles in ${title}`):(isZh?`筛选「${title}」已收藏文章`:`Show saved articles in ${title}`),
    icon:'bookmark',
    badge:uiText('Bots'),
    keywords:'saved bookmark articles channel 收藏 频道',
    run:()=>{const next=!saved;setSaved(next);setRevealed(null);following.current=!next;if(next&&feed.current)feed.current.scrollTop=0},
   },
   {
    id:sourceKey+':view-cycle',
    title:view==='board'?(isZh?`切换「${title}」为对话流视图`:`Switch ${title} to Stream view`):(isZh?`切换「${title}」为看板视图`:`Switch ${title} to Board view`),
    icon:'layout',
    badge:uiText('Bots'),
    keywords:'board stream posts view 看板 视图',
    run:()=>changeView(view==='board'?'conversation':'board'),
   },
   {
    id:sourceKey+':open-library',
    title:isZh?`在 Library 打开「${channel.name}」文件夹`:`Open ${channel.name} folder in Library`,
    icon:'folder-library',
    badge:'Library',
    keywords:'library folder downloads 资源库 文件夹',
    run:()=>openChannelFolderInLibrary(channel.id,channel.name),
   },
   {
    id:sourceKey+':sources',
    title:isZh?`管理「${channel.name}」信息源订阅`:`Manage ${channel.name} sources & authors`,
    icon:'list-selection',
    badge:uiText('Bots'),
    keywords:'sources authors rss subscribe 订阅 作者',
    run:()=>setManager({}),
   },
  ])
 },[viewSurfaceVisible,channel.id,channel.name,title,saved,view,isZh,changeView])

 useEffect(()=>{
  const listener=(event:KeyboardEvent)=>{
   const el=sectionRef.current
   if(!viewSurfaceVisibleRef.current||!el||!el.isConnected||el.closest('[hidden], [inert], [data-view-frozen="true"]')||(el.closest('.news-view')&&document.documentElement.dataset.presentation&&document.documentElement.dataset.presentation!=='news'))return
   if(isImeComposing(event))return
   if((event.metaKey||event.ctrlKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='f'&&!hasVisibleModalDialog()){
    event.preventDefault()
    setSearching(true)
    search.current?.focus()
   }
  }
  window.addEventListener('keydown',listener)
  return()=>window.removeEventListener('keydown',listener)
 },[])

 // Consume deterministic jump/route intent once surface is visible and initial feed finished loading (no rAF polling loop).
 useLayoutEffect(()=>{
  if(!viewSurfaceVisible||history.loading)return
  const target=messengerUI.jump
  if(target?.conversation!==conversation)return
  if(!isSurfaceNodeActive(sectionRef.current))return
  let cancelled=false
  void reveal(target.id,target.quote).then(completed=>{
   if(!cancelled&&completed){
    messengerActions.setJump(previous=>previous===target?null:previous)
   }
  })
  return()=>{cancelled=true}
 },[messengerUI.jump,conversation,viewSurfaceVisible,viewActivationEpoch,history.loading])
 useLayoutEffect(()=>{
  if(!viewSurfaceVisible||view!=='conversation'||!sourcesReady||history.loading||history.more||!reading.ready||readingMemory.restoring||filtered||jumping.current||messengerUI.jump?.conversation===conversation)return
  if(!positioned.current||earlierRequested.current){
   const target=firstUnread
   const beginUnreadAnchor=(anchorId:string)=>{
    clearUnreadAnchor()
    unreadAnchorRef.current=anchorId
    unreadAnchorTimerRef.current=setTimeout(()=>{
     if(unreadAnchorRef.current===anchorId)unreadAnchorRef.current=null
     unreadAnchorTimerRef.current=null
    },650)
   }
   if(target&&displayedTimeline.length>CHANNEL_VIRTUALIZE_THRESHOLD&&viewport.current?.managed){
    const controller=new AbortController();following.current=false
    void viewport.current.scrollToMessage(target,{block:'start',signal:controller.signal}).then(row=>{
     const el=feed.current;if(controller.signal.aborted||!row||!el)return
     beginUnreadAnchor(target)
     alignToUnreadAnchor(target)
     requestAnimationFrame(()=>{if(unreadAnchorRef.current===target)alignToUnreadAnchor(target)})
     setUnreadBoundary(target)
     earlierRequested.current=false;positioned.current=true;setReadPositioned(true)
    })
    return()=>controller.abort()
   }
   if(target&&alignToUnreadAnchor(target)){
    beginUnreadAnchor(target)
    requestAnimationFrame(()=>{if(unreadAnchorRef.current===target)alignToUnreadAnchor(target)})
    setUnreadBoundary(target)
   }else if(!positioned.current){
    if(displayedTimeline.length<=2){
     following.current=false
     if(feed.current)feed.current.scrollTop=0
     setAway(false)
    }else latest()
   }
   earlierRequested.current=false;positioned.current=true;setReadPositioned(true)
  }else if(following.current&&!unreadAnchorRef.current&&displayedTimeline.length>2)latest()
 },[viewSurfaceVisible,view,timeline,displayedTimeline.length,sourcesReady,history.loading,history.more,reading.ready,readingMemory.restoring,firstUnread,filtered,messengerUI.jump,alignToUnreadAnchor,clearUnreadAnchor])
 useEffect(()=>{const el=feed.current;if(!el)return;const check=()=>{if(view==='conversation'&&unreadAnchorRef.current&&!filteredRef.current&&!jumping.current&&!readingRestoringRef.current)alignToUnreadAnchor(unreadAnchorRef.current);else if(view==='conversation'&&positioned.current&&following.current&&!filteredRef.current&&!jumping.current&&!readingRestoringRef.current&&displayedTimelineRef.current.length>2)latest();else syncAway()};const observer=new ResizeObserver(check);observer.observe(el);if(el.firstElementChild)observer.observe(el.firstElementChild);return()=>observer.disconnect()},[view,hasFeedContent,syncAway,alignToUnreadAnchor])
 useEffect(()=>{if(!viewSurfaceVisible)return;if(!hasFeedContent){setAway(false);return}const raf=requestAnimationFrame(()=>syncAway());return()=>cancelAnimationFrame(raf)},[viewSurfaceVisible,view,hasFeedContent,timeline.length,postsTimelineItems.length,history.loading,syncAway])
 useLayoutEffect(()=>()=>{jumpHighlightCleanupRef.current?.();jumpHighlightCleanupRef.current=null;messengerActions.setJump(previous=>previous?.conversation===conversation?null:previous)},[conversation,messengerActions.setJump])
 useEffect(()=>()=>{clearUnreadAnchor();cancelBottomJump();if(scrollRaf.current)cancelAnimationFrame(scrollRaf.current);latestSequence.current++;jumpSequence.current++;revealController.current?.abort()},[conversation,cancelBottomJump,clearUnreadAnchor])
 const applyStreamJumpHighlight=useCallback((node:HTMLElement,id:string,body:string,quote?:MessageQuote)=>{
  jumpHighlightCleanupRef.current?.()
  node.dataset.messageJump='true'
  node.dataset.replyHighlight='true'
  const stopQuote=quote&&node.querySelector('[data-quote-text]')?highlightQuote(node,body,quote):()=>{}
  const timer=setTimeout(()=>{
   if(node.isConnected){delete node.dataset.messageJump;delete node.dataset.replyHighlight}
   stopQuote()
   if(jumpHighlightCleanupRef.current===cleanup)jumpHighlightCleanupRef.current=null
  },2400)
  const cleanup=()=>{
   clearTimeout(timer)
   stopQuote()
   if(node.isConnected){delete node.dataset.messageJump;delete node.dataset.replyHighlight}
  }
  jumpHighlightCleanupRef.current=cleanup
 },[conversation])
 const selectedSourcesRef=useRef(selectedSources);selectedSourcesRef.current=selectedSources
 const savedRef=useRef(saved);savedRef.current=saved
 const queryRef=useRef(query);queryRef.current=query
 const historyRef=useRef(history);historyRef.current=history
 const postsTimelineItemsRef=useRef(postsTimelineItems);postsTimelineItemsRef.current=postsTimelineItems
 const documentAlbumsRef=useRef(documentAlbums);documentAlbumsRef.current=documentAlbums
 const scrollFeedNodeToCenter=useCallback((node:HTMLElement)=>{
  const area=feed.current
  if(!area||!node.isConnected)return
  const areaRect=area.getBoundingClientRect()
  const nodeRect=node.getBoundingClientRect()
  const scale=area.offsetHeight?areaRect.height/area.offsetHeight:1
  const headerOverlap=header.current?Math.max(0,header.current.getBoundingClientRect().bottom-areaRect.top):0
  const visibleHeight=Math.max(80,areaRect.height-headerOverlap)
  const targetTop=areaRect.top+headerOverlap+Math.max(16,(visibleHeight-nodeRect.height)/2)
  const delta=(nodeRect.top-targetTop)/scale
  const maxScroll=Math.max(0,area.scrollHeight-area.clientHeight)
  area.scrollTop=Math.min(maxScroll,Math.max(0,area.scrollTop+delta))
 },[])
 /** Explicitly leave current filter/view and scroll to the post inside the full conversation timeline. */
 const locateInStream=async(id:string,quote?:MessageQuote)=>{
  setDetailId(null);setContextDrawer(null);chooseSources([]);changeView('conversation')
  jumpHighlightCleanupRef.current?.();jumpHighlightCleanupRef.current=null
  const sequence=++jumpSequence.current;revealController.current?.abort();const controller=new AbortController();revealController.current=controller;following.current=false;jumping.current=true;setJumpError('');setInput('');setQuery('');setSaved(false)
  try{
   const post=await api.call<ChannelPost>('channel.post',{id});if(sequence!==jumpSequence.current)return;if(post.channelId!==channel.id){void messengerActions.navigate({conversation:'channel:'+post.channelId,id,quote});return}setRevealed(post);history.changed(id,post)
   await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))
   if(sequence!==jumpSequence.current)return
   const node=viewport.current?.managed&&displayedTimelineRef.current.length>CHANNEL_VIRTUALIZE_THRESHOLD
    ?await viewport.current.scrollToMessage(id,{block:'center',signal:controller.signal})
    :feed.current?.querySelector<HTMLElement>(`[data-chat-item="${CSS.escape(id)}"]`)
   if(sequence!==jumpSequence.current)return
   if(node){
    scrollFeedNodeToCenter(node)
    positioned.current=true;setReadPositioned(true);applyStreamJumpHighlight(node,id,post.body,quote)
   }
  }catch(cause){if(sequence===jumpSequence.current)setJumpError((cause as Error).message)}finally{if(sequence===jumpSequence.current)jumping.current=false}
 }
 /** Direct in-place reference jump: preserve current view mode (Board / Posts / Channel), never pop open a detail drawer/modal, and scroll smoothly to the target news item. */
 const reveal=async(id:string,quote?:MessageQuote):Promise<boolean>=>{
  if(!viewSurfaceVisibleRef.current||!isSurfaceNodeActive(sectionRef.current))return false
  jumpHighlightCleanupRef.current?.();jumpHighlightCleanupRef.current=null
  const sequence=++jumpSequence.current;revealController.current?.abort();const controller=new AbortController();revealController.current=controller;setJumpError('')
  readingMemory.cancelRestore()
  const waitFrames=(count=2)=>new Promise<void>(resolve=>{
   const step=(left:number)=>{if(left<=0)resolve();else requestAnimationFrame(()=>step(left-1))}
   step(count)
  })
  try{
   const post=await api.call<ChannelPost>('channel.post',{id})
   if(sequence!==jumpSequence.current)return false
   if(!viewSurfaceVisibleRef.current||!isSurfaceNodeActive(sectionRef.current))return false
   if(post.channelId!==channel.id){void messengerActions.navigate({conversation:'channel:'+post.channelId,id,quote});return true}
   setDetailId(null)
   setContextDrawer(null)
   let filterChanged=false
   if(savedRef.current&&!post.saved){setSaved(false);filterChanged=true}
   if(queryRef.current&&!historyRef.current.posts.some(item=>item.id===id)){setInput('');setQuery('');filterChanged=true}
   if(selectedSourcesRef.current.length>0&&!selectedSourcesRef.current.includes(post.sourceId)){chooseSources([]);filterChanged=true}
   if(filterChanged){
    await waitFrames(2)
    for(let tries=0;tries<40&&historyRef.current.loading;tries++){
     if(sequence!==jumpSequence.current)return false
     await new Promise(resolve=>setTimeout(resolve,25))
    }
    if(sequence!==jumpSequence.current||!viewSurfaceVisibleRef.current||!isSurfaceNodeActive(sectionRef.current))return false
   }
   let pagesLoaded=0
   while(!historyRef.current.posts.some(item=>item.id===id)&&historyRef.current.cursor&&pagesLoaded<6){
    const prevCount=historyRef.current.posts.length
    pagesLoaded++
    await historyRef.current.loadMore()
    await waitFrames(1)
    if(sequence!==jumpSequence.current||!viewSurfaceVisibleRef.current||!isSurfaceNodeActive(sectionRef.current))return false
    if(historyRef.current.posts.length<=prevCount)break
   }
   const existing=historyRef.current.posts.find(item=>item.id===id)
   if(!existing){
    setRevealed(post)
   }else if(existing.body!==post.body){
    historyRef.current.changed(id,post)
    setRevealed(post)
   }
   await waitFrames(2)
   if(sequence!==jumpSequence.current||!viewSurfaceVisibleRef.current||!isSurfaceNodeActive(sectionRef.current))return false
   const activeView=viewRef.current
   following.current=false;jumping.current=true
   try{
    let node:HTMLElement|null=null
    if(activeView==='board'){
     node=feed.current?.querySelector<HTMLElement>(`[data-news-id="${CSS.escape(id)}"]`)??null
     if(node){
      scrollFeedNodeToCenter(node)
      await waitFrames(2)
      if(sequence===jumpSequence.current&&node.isConnected)scrollFeedNodeToCenter(node)
     }
    }else if(activeView==='posts'){
     const virtualized=Boolean(postsViewport.current?.managed&&postsTimelineItemsRef.current.length>CHANNEL_VIRTUALIZE_THRESHOLD)
     node=virtualized
      ?await postsViewport.current!.scrollToMessage(id,{block:'center',signal:controller.signal})
      :feed.current?.querySelector<HTMLElement>(`[data-chat-item="${CSS.escape(id)}"]`)??null
     if(sequence!==jumpSequence.current||!viewSurfaceVisibleRef.current||!isSurfaceNodeActive(sectionRef.current))return false
     if(node)scrollFeedNodeToCenter(node)
    }else{
     const albumFirstId=post.telegram?.groupId&&post.files?.length
      ?documentAlbumsRef.current.get(post.sourceId+'/'+post.telegram.groupId)?.[0]?.id
      :undefined
     const domId=displayedTimelineRef.current.some(entry=>entry.id===id)?id:(albumFirstId??id)
     const virtualized=Boolean(viewport.current?.managed&&displayedTimelineRef.current.length>CHANNEL_VIRTUALIZE_THRESHOLD)
     node=virtualized
      ?await viewport.current!.scrollToMessage(domId,{block:'center',signal:controller.signal})
      :feed.current?.querySelector<HTMLElement>(`[data-chat-item="${CSS.escape(domId)}"]`)??null
     if(sequence!==jumpSequence.current||!viewSurfaceVisibleRef.current||!isSurfaceNodeActive(sectionRef.current))return false
     if(node)scrollFeedNodeToCenter(node)
     positioned.current=true;setReadPositioned(true)
    }
    if(node&&node.isConnected){
     applyStreamJumpHighlight(node,id,post.body,quote)
     if(feed.current){
      const gap=Math.max(0,feed.current.scrollHeight-feed.current.clientHeight)-feed.current.scrollTop
      setAway(gap>80)
     }
     readingMemory.remember()
    }
    return true
   }finally{if(sequence===jumpSequence.current)jumping.current=false}
  }catch(cause){if(sequence===jumpSequence.current&&viewSurfaceVisibleRef.current){setJumpError((cause as Error).message);return true}return false}
 }
 const loadEarlierUnread=async()=>{earlierRequested.current=true;following.current=false;setReadPositioned(false);if(history.cursor)await history.loadMore()}
 const loadEarlier=()=>{if(view!=='conversation'||!positioned.current||jumping.current||!history.cursor||history.loading||history.more||history.error)return;following.current=false;void history.loadMore()}
 const activeSingleSource=selectedSources.length===1?availableSources.find(item=>item.id===selectedSources[0]):undefined
 const activeSingleLabel=activeSingleSource?formatChannelAuthor(activeSingleSource.platform,activeSingleSource.name):channel.name
 const activeSingleLocator=activeSingleSource?(activeSingleSource.platform==='x'&&!activeSingleSource.locator.startsWith('@')&&!activeSingleSource.locator.startsWith('http')?`@${activeSingleSource.locator}`:activeSingleSource.locator):undefined
 const quotePosts=useMemo(()=>(view==='posts'?postsTimelineItems:postItems).map(post=>({id:post.id,source:post.body,title:post.title,authorName:formatChannelAuthor(post.plugin,post.authorName||post.sourceName),channelId:post.channelId,url:post.url||undefined})),[view,postsTimelineItems,postItems])
 const handleChannelQuote=useCallback((id:string,quote:MessageQuote)=>{const post=(view==='posts'?postsTimelineItems:postItems).find(entry=>entry.id===id);if(!post)return;messengerActions.setReplyTarget({conversation,id:post.id,quote,text:[post.title,post.body,post.url].filter(Boolean).join('\n\n'),images:postPhotos(post).length})},[view,postsTimelineItems,postItems,conversation,messengerActions])
 const jumpUnread=scopeSummary?.unreadCount??0
 const displayPostCount=activeSingleSource?activeSingleSource.postCount:selectedSources.length>0?scopeSources.reduce((sum,item)=>sum+item.postCount,0):current.postCount
 const showJump=hasFeedContent&&(view==='conversation'?(away||(!filtered&&jumpUnread>0&&!following.current)):away)
 const subscriberLabel=current.subscriberCount?uiText('{0} subscribers',[compactCount(current.subscriberCount)]):uiText(current.kind==='reddit'?'{0} sources':current.sourceCount===1?'{0} author':'{0} authors',[current.sourceCount])
 return <section ref={sectionRef} className={'message-conversation channel-conversation'+(current.engine?.kind==='external'&&current.engine.fileStorage?' telegram-document-channel':'')} data-channel-triage-root="true" data-channel-id={channel.id} data-channel-kind={channel.kind} data-feed-view={view} aria-label={uiText('Channel {0}',[title])}>
  <FloatingScrollDate scrollRef={feed} active={view==='conversation'} className="is-channel"/>
  <div ref={header} className="channel-reader-header channel-feed-toolbar" onPointerDownCapture={event=>handleTelegramRipplePointerDown(event,'.channel-view-switch > button, .message-thread-actions button')} onClickCapture={event=>handleTelegramRippleClick(event,'.channel-view-switch > button, .message-thread-actions button')}>
  <header className="message-thread-header">
   <div className="channel-header-left">
    <button className="message-back" aria-label={uiText('Back to conversations')} title={uiText('Back to conversations')} onClick={onBack}><Icon name="arrow-left"/></button>
    <div className="message-person channel-person">
     <button type="button" className="channel-header-avatar" aria-label={uiText('Channel information')} title={uiText('Channel information')} onClick={()=>setProfile({})}>
      <ChannelAvatar kind={channel.kind} avatar={channel.avatar} name={channel.name}/>
     </button>
     <div className="channel-identity-copy">
      <div className="channel-identity-line">
       <strong title={activeSingleSource?.name??channel.name}>{activeSingleLabel}</strong>
       {current.storage?.kind==='remote'&&<span className="channel-header-host-pill" title={[current.storage.hostName,current.storage.directory].filter(Boolean).join(' · ')||uiText('Cloud host')}>
        <Icon name="server"/><span>{current.storage.hostName||uiText('Cloud host')}</span>
       </span>}
      </div>
      <small className="channel-header-subtitle">
       <span title={activeSingleSource?.locator}>{activeSingleSource?`${channelPlatform(activeSingleSource.platform)} · ${activeSingleLocator}`:subscriberLabel}</span>
       {displayPostCount>0&&<><b aria-hidden="true">·</b><span>{uiText(displayPostCount===1?'{0} post':'{0} posts',[displayPostCount.toLocaleString(isZh?'zh-CN':'en-US')])}</span></>}
       {jumpUnread>0&&<><b aria-hidden="true">·</b><span className="channel-header-unread">{uiText('{0} unread',[compactCount(jumpUnread)])}</span></>}
      </small>
     </div>
    </div>
   </div>
   <ChannelViewSwitch value={view} onChange={changeView}/>
   <div className="channel-header-right">
    {view==='board'&&<BoardColumnsControl value={boardColumns} onChange={changeBoardColumns}/>}
    <div className="message-thread-actions">
     <button aria-label={uiText('Search channel')} aria-pressed={searching} title={uiText('Search channel')} onClick={()=>searching?closeSearch():setSearching(true)}><Icon name="search"/></button>
     <button aria-label={uiText('Saved articles')} aria-pressed={saved} title={uiText('Saved articles')} onClick={()=>{const next=!saved;setSaved(next);setRevealed(null);following.current=!next;if(next&&feed.current)feed.current.scrollTop=0}}><Icon name="bookmark"/></button>
     <button ref={optionsButton} aria-label={uiText('Channel options')} title={uiText('Channel options')} aria-haspopup="menu" aria-expanded={!!options} onClick={event=>{const box=event.currentTarget.getBoundingClientRect();setOptions(options?null:{x:box.right-256,y:box.bottom+8})}}><Icon name={refreshing?'loading':'settings-gear'}/></button>
    </div>
   </div>
  </header>
  {availableSources.length>1&&<ChannelSourceTabs channelId={channel.id} sources={availableSources} values={selectedSources} onChange={chooseSources} onAll={toggleAll} onAuthor={handleAuthor}/>}
  {view==='conversation'&&!filtered&&earlierUnread&&<div className="channel-earlier-unread"><span><Icon name="mail"/>{uiText(scopeSummary?.unreadCount===1?'{0} unread update':'{0} unread updates',[scopeSummary?.unreadCount??0])}</span><button disabled={loadingEarlier||!reading.ready} onClick={()=>void loadEarlierUnread()}>{uiText(loadingEarlier?'Loading…':'Load earlier unread ({0})',[earlierCount||(scopeSummary?.unreadCount??0)])}<Icon name="arrow-up"/></button></div>}
  {searching&&<label className="channel-feed-search"><Icon name="search"/><input ref={search} value={input} aria-label={uiText('Search channel articles')} placeholder={uiText('Search articles…')} onChange={event=>{const val=event.target.value;setInput(val);setRevealed(null);following.current=!val.trim();if(val.trim()&&feed.current)feed.current.scrollTop=0}} onKeyDown={event=>{if(event.key==='Escape'&&!isImeComposing(event))closeSearch()}}/><button aria-label={uiText('Close search')} title={uiText('Close search')} onClick={closeSearch}><Icon name="close"/></button></label>}
  {(history.error||reading.error||jumpError||latestError||bottomReadError.error)&&<p className="channel-inline-error" role="alert"><span>{uiText(history.error||reading.error||jumpError||latestError||bottomReadError.error)}</span><button onClick={()=>{if(latestError)void readLatest();else{void history.retry();reading.refresh()}}}>{uiText('Retry')}</button></p>}
  <div ref={progressTrack} className="reading-progress-track" aria-hidden="true"><span ref={progressFill} className="reading-progress-fill"/></div>
  </div>
  <div className={'channel-feed '+(view==='board'?'channel-post-feed':view==='posts'?'channel-posts-timeline-feed':'channel-timeline group-transcript')} ref={feed} data-reading-key={!filtered?readingKey:undefined} data-top-aligned={view==='conversation'&&(filtered||displayedTimeline.length<=2)?'true':undefined} data-filtered={view==='conversation'&&filtered?'true':undefined} tabIndex={0} aria-label={uiText('Channel messages')} aria-busy={history.loading} onPointerDown={takeReadingControl} onTouchMove={event=>{if(event.touches.length===1)takeReadingControl()}} onKeyDown={event=>{if(['ArrowUp','ArrowDown','PageUp','PageDown','Home','End'].includes(event.key)){takeReadingControl();if(['ArrowUp','PageUp','Home'].includes(event.key))following.current=false;else if(event.key==='End')following.current=true}}} onWheel={event=>{if(event.ctrlKey)return;if(event.deltaY){takeReadingControl();if(view==='conversation'&&event.deltaY<0){following.current=false;if((feed.current?.scrollTop??Infinity)<120)loadEarlier()}}}} onScroll={()=>{if(scrollRaf.current)return;scrollRaf.current=requestAnimationFrame(()=>{scrollRaf.current=0;const el=feed.current;if(!el)return;const maxScroll=Math.max(0,el.scrollHeight-el.clientHeight);if(progressTrack.current&&progressFill.current){const active=maxScroll>120&&el.scrollTop>10;progressTrack.current.dataset.active=active?'true':'false';if(active)progressFill.current.style.transform=`scaleX(${Math.min(1,Math.max(0,el.scrollTop/maxScroll))})`}if(el.dataset.channelZooming)return;const gap=maxScroll-el.scrollTop;if(view==='conversation'){if(positioned.current&&!jumping.current&&!unreadAnchorRef.current&&!filteredRef.current)following.current=gap<5;setAway(gap>80);readingMemory.remember();if(el.scrollTop<120)loadEarlier()}else{setAway(gap>80);readingMemory.remember()}})}}>
   {!hasFeedContent&&<div className="channel-feed-empty hub-empty-state"><ChannelAvatar kind={displayKind} avatar={displayAvatar} name={title} social={!!sourceId}/><h2>{uiText(history.loading?'Loading articles…':query?'No matching articles':saved?'Save something worth keeping':'Your next discovery starts here')}</h2><p>{uiText(query?'Try another phrase.':saved?'Save an article to keep a local copy.':'New articles from your followed authors will appear here.')}</p>{!history.loading&&!saved&&!query&&<button onClick={()=>setManager({})}><Icon name="person"/>{uiText('Manage authors')}</button>}</div>}
   {hasFeedContent&&<div className="channel-zoom-sizer"><div className="channel-zoom-stage">
    {view==='conversation'&&history.cursor&&<div className="channel-earlier"><button className="channel-load-more" disabled={history.loading||history.more} onClick={()=>{following.current=false;void history.loadMore()}}>{uiText(history.more?'Loading…':'Load earlier articles')}</button></div>}
    {view==='posts'&&<ChannelPostsTimeline scrollRef={feed} viewportRef={postsViewport} contentScale={zoom.value} posts={postsTimelineItems} channelKind={channel.kind} sourceAvatar={channel.avatar} channelStorage={current.storage} loading={history.loading||history.more} canLoadMore={!!history.cursor} onMore={()=>void history.loadMore()} onRefresh={()=>void refreshFeed()} onChanged={changed} onAuthor={handleAuthor}/>}
    {view==='board'&&postItems.length>0&&<ChannelPostFeed posts={postItems} sourceAvatar={channel.avatar} columns={boardColumns} onOpen={post=>setDetailId(post.id)} onAuthor={handleAuthor} onChanged={changed}/>}
    {view==='board'&&history.cursor&&<button className="channel-load-more" disabled={history.loading||history.more} onClick={()=>void history.loadMore()}>{uiText(history.more?'Loading…':'Load earlier articles')}</button>}
    {view==='conversation'&&<MessageViewport items={displayedTimeline} scrollRef={feed} apiRef={viewport} enabled={view==='conversation'} contentScale={zoom.value} renderAllBelow={CHANNEL_VIRTUALIZE_THRESHOLD} following={()=>following.current} onProgrammaticScroll={()=>{}} renderItem={(entry,index)=>{
     const prevEntry=index>0?displayedTimeline[index-1]:undefined
     const nextEntry=index+1<displayedTimeline.length?displayedTimeline[index+1]:undefined
     const activeUnreadMarkerId=earlierRequested.current?firstUnread:dividerId
     const showDate=!prevEntry||new Date(prevEntry.time).toDateString()!==new Date(entry.time).toDateString()
     const showUnreadMarker=entry.id===activeUnreadMarkerId
     const nextHasDate=!!nextEntry&&new Date(entry.time).toDateString()!==new Date(nextEntry.time).toDateString()
     const nextHasUnread=!!nextEntry&&nextEntry.id===activeUnreadMarkerId
     const threadConnectTop=!showDate&&!showUnreadMarker&&!!prevEntry&&isXThreadPair(prevEntry.post,entry.post)
     const threadConnectBottom=!nextHasDate&&!nextHasUnread&&!!nextEntry&&isXThreadPair(entry.post,nextEntry.post)
     return <Fragment key={entry.id}>{showDate&&<MessageDate value={entry.time}/>}{showUnreadMarker&&<div data-channel-unread={entry.id}><UnreadDivider/></div>}<div className={'channel-news-item'+(threadConnectBottom?' is-thread-head':'')+(threadConnectTop?' is-thread-cont':'')} data-chat-item={entry.id} data-post-time={entry.time}><ChannelNewsCard post={entry.post} channelName={channel.name} sessions={store.sessions} album={entry.post.telegram?.groupId?documentAlbums.get(entry.post.sourceId+'/'+entry.post.telegram.groupId):undefined} sourceAvatar={channel.avatar} channelStorage={current.storage} inPlatformChannel={channel.kind===entry.post.plugin} threadConnectTop={threadConnectTop} threadConnectBottom={threadConnectBottom} unread={reading.entries.get(entry.id)?.state==='unread'} onAuthor={handleAuthor} onChanged={getChangedHandler(entry.id)}/><span className="reply-seen-marker" data-channel-read={entry.id} aria-hidden="true"/></div></Fragment>
    }}/>}
   </div></div>}
  </div>
  <QuoteSelection container={feed} messages={quotePosts} conversation={conversation} sourceTitle={channel.name} identity={feedKey+':'+view} enabled={surfaceVisible&&view!=='board'&&!detailId&&!contextDrawer&&!profile&&!manager&&!accessOpen&&!migrating&&!messengerUI.library&&!messengerUI.forward&&!messengerUI.replyTarget} onQuote={handleChannelQuote}/>
  <button ref={zoom.indicator} hidden type="button" className="channel-zoom-indicator" title={uiText('Reset posts size')} onClick={()=>zoom.change(1)}/>
  <div className="channel-reader-controls" hidden={!hasFeedContent&&!(view==='conversation'&&filtered)} onPointerDownCapture={event=>handleTelegramRipplePointerDown(event,'.channel-jump-latest')} onClickCapture={event=>handleTelegramRippleClick(event,'.channel-jump-latest')}>
  <button className="channel-jump-latest" data-visible={showJump?'true':'false'} aria-hidden={!showJump||undefined} tabIndex={showJump?0:-1} disabled={!showJump||(view==='conversation'&&(markingLatest||history.loading||history.more))} aria-busy={view==='conversation'&&(markingLatest||history.loading||history.more)} aria-label={uiText(view==='conversation'?'Latest messages':'Scroll to bottom')} title={uiText(view==='conversation'?'Latest messages':'Scroll to bottom')} onClick={jumpToBottom}>{view==='conversation'&&jumpUnread>0&&<span className="channel-jump-badge" aria-hidden="true">{compactCount(jumpUnread)}</span>}<Icon name={view==='conversation'&&markingLatest?'loading':'arrow-down'}/></button>
  {view==='conversation'&&filtered&&<div className="channel-filter-note"><button onClick={()=>{setInput('');setQuery('');setSaved(false);following.current=true}}><Icon name="arrow-left"/>{isZh?'查看全部帖子':'Show all posts'}</button></div>}

  </div>
  {viewSurfaceVisible&&view==='board'&&detailId&&!contextDrawer&&<ChannelPostDetail key={detailId} id={detailId} channelId={channel.id} sourceId={selectedSourceId} sourceAvatar={channel.avatar} channelStorage={current.storage} blocked={!!profile||!!manager||!!accessOpen||!!migrating||!!messengerUI.library||!!messengerUI.forward||!!messengerUI.replyTarget} onClose={()=>setDetailId(null)} onChanged={post=>changed(detailId,post)} onAuthor={handleAuthor}/>}
  {viewSurfaceVisible&&contextDrawer&&<ChannelPostDetail key={'drawer:'+contextDrawer.id} id={contextDrawer.id} channelId={channel.id} presentation="drawer" quote={contextDrawer.quote} sourceAvatar={channel.avatar} channelStorage={current.storage} blocked={!!profile||!!manager||!!accessOpen||!!migrating||!!messengerUI.library||!!messengerUI.forward||!!messengerUI.replyTarget} onClose={()=>setContextDrawer(null)} onLocateInStream={()=>{const targetId=contextDrawer.id,targetQuote=contextDrawer.quote;setContextDrawer(null);void locateInStream(targetId,targetQuote)}} onChanged={post=>changed(contextDrawer.id,post)} onAuthor={handleAuthor}/>}
  {viewSurfaceVisible&&options&&<MessageMenu anchor={options} trigger={optionsButton.current} label={uiText('Channel options')} className="channel-options-menu" onClose={()=>setOptions(null)}>
   <span className="messenger-menu-label">{channel.name}</span>
   {jumpUnread>0&&<button role="menuitem" disabled={markingLatest} onClick={()=>{setOptions(null);void readLatest(false,false,true)}}><Icon name="check-all"/>{uiText('Mark all read')}</button>}
   {view!=='conversation'&&<button role="menuitem" disabled={history.loading||refreshing} onClick={()=>{setOptions(null);void refreshFeed()}}><Icon name="refresh"/>{uiText(view==='board'?'Refresh board':'Refresh posts')}</button>}
   <button role="menuitemcheckbox" aria-checked={saved} onClick={()=>{setOptions(null);const next=!saved;setSaved(next);setRevealed(null);following.current=!next;if(next&&feed.current)feed.current.scrollTop=0}}><Icon name="bookmark"/>{uiText('Saved articles')}</button>
   <button role="menuitem" onClick={()=>{setOptions(null);void openChannelFolderInLibrary(channel.id,channel.name)}}><Icon name="folder-library"/>{uiText('Open channel folder in Library')}</button>
   <button role="menuitem" onClick={()=>{setOptions(null);setMigrating(true)}}><Icon name="arrow-swap"/>{uiText('Migrate storage…')}</button>
   <div className="channel-posts-zoom" role="group" aria-label={uiText('Posts size')}><span>{uiText('Posts size')}</span><button aria-label={uiText('Zoom out posts')} title={uiText('Zoom out posts')} disabled={zoom.value<=.5} onClick={()=>zoom.change(zoom.value-.1)}><Icon name="zoom-out"/></button><button aria-label={uiText('Reset posts size')} title={uiText('Pinch to resize posts')} onClick={()=>zoom.change(1)}>{Math.round(zoom.value*100)}%</button><button aria-label={uiText('Zoom in posts')} title={uiText('Zoom in posts')} disabled={zoom.value>=2} onClick={()=>zoom.change(zoom.value+.1)}><Icon name="zoom-in"/></button></div>
   <hr/>
   <button role="menuitem" onClick={()=>{setOptions(null);setManager({})}}><Icon name="list-selection"/>{uiText('Manage channels and authors')}</button>
   <button role="menuitem" onClick={()=>{setOptions(null);setAccessOpen({sourceId:activeSingleSource?.id})}}><Icon name="shield"/>{uiText('Channel access')}</button>
   <button role="menuitem" onClick={()=>{setOptions(null);setProfile({})}}><Icon name="info"/>{uiText('Channel information')}</button>
  </MessageMenu>}
  {accessOpen&&<ChannelAdminDialog channel={channel} store={store} initialSource={accessOpen.sourceId} onClose={()=>setAccessOpen(null)}/>}
  {profile&&<ChannelProfileDialog sourceId={profile.sourceId} channel={channel} onClose={()=>setProfile(null)} onMigrate={()=>{setProfile(null);setMigrating(true)}} onAccess={()=>{setAccessOpen({sourceId:profile.sourceId});setProfile(null)}} onManage={()=>{setManager({sourceId:profile.sourceId});setProfile(null)}}/>}
  {manager&&<ChannelSourcesDialog channelId={channel.id} sourceId={manager.sourceId} onClose={()=>{setManager(null);setRevealed(null)}}/>}
  {viewSurfaceVisible&&migrating&&<Suspense fallback={null}><StorageMigrationModal entityKind="channel" entityId={channel.id} entityName={channel.name} expectedRevision={channel.revision} current={{kind:current.storage?.kind??'local',hostId:current.storage?.hostId,hostName:current.storage?.hostName,directory:current.storage?.directory??'',managed:current.storage?.managed}} onClose={()=>setMigrating(false)} onMigrated={()=>{void refreshFeed()}}/></Suspense>}
 </section>
},(prev,next)=>(
 prev.channel===next.channel&&
 prev.sourceId===next.sourceId&&
 prev.onBack===next.onBack&&
 prev.store.sessions===next.store.sessions&&
 prev.store.avatarCatalog===next.store.avatarCatalog&&
 prev.store.preferences?.messageWallpaper===next.store.preferences?.messageWallpaper&&
 prev.store.preferences?.theme===next.store.preferences?.theme&&
 prev.store.preferences?.viewAppearance?.messages?.theme===next.store.preferences?.viewAppearance?.messages?.theme
))
