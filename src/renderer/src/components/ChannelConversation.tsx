import {useReadAtBottom} from '../chat/useReplyRead'
import {readingPosition,useReadingPosition} from '../chat/useReadingPosition'
import {TelegramWallpaper} from '../chat/TelegramWallpaper'
import {ChannelAdminDialog} from './ChannelAdminDialog'
import {useCatalog} from './useCatalog'
import type {SocialElement} from '../../../shared/message-categories'
import {ConversationWorkspace} from './ConversationWorkspace'
import {Fragment,memo,useCallback,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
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
import {consumePendingTraceFlash,triggerTraceFlashOnElement} from '../chat/saveToStudyMindMap'
import {useChannelKeyboardTriage} from '../chat/useChannelKeyboardTriage'
import {highlightQuote} from '../chat/quoteTextRange'
import {ChannelNewsCard} from './ChannelNewsCard'
import {ChannelPostFeed,ChannelViewSwitch} from './ChannelPostFeed'
import {ChannelSourceTabs} from './ChannelSourceTabs'
import {ChannelProfileDialog} from './ChannelProfileDialog'
import {ChannelPostsTimeline} from './ChannelPostsTimeline'
import {ChannelPostDetail} from './ChannelPostDetail'
import {postPhotos,type ChannelFeedView} from './channel-post-model'
import {ChannelSourcesDialog} from './ChannelSourcesDialog'
import {ChannelEventTriggersDialog} from './ChannelEventTriggersDialog'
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

const compactCount=(count:number)=>count>=1000?`${(count/1000).toFixed(count>=10000?0:1).replace(/\.0$/,'')}K`:String(count)
const smoothBehavior=():ScrollBehavior=>typeof window!=='undefined'&&window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'
const CHANNEL_VIRTUALIZE_THRESHOLD=24

export const ChannelConversation=memo(function ChannelConversation({channel,store,onBack,sourceId}:{channel:ChannelView;store:Store;onBack:()=>void;sourceId?:string}){
 useI18n()
 const isZh=interfaceLanguage()==='zh-CN'
 const [profile,setProfile]=useState<{sourceId?:string}|null>(null),[refreshing,setRefreshing]=useState(false),[accessOpen,setAccessOpen]=useState(false),[triggersOpen,setTriggersOpen]=useState<{watchAuthor?:boolean;sourceId?:string}|null>(null),[workspaceOpen,setWorkspaceOpen]=useState(false),[detailId,setDetailId]=useState<string|null>(null),[contextDrawer,setContextDrawer]=useState<{id:string;quote?:MessageQuote}|null>(null)
 const [options,setOptions]=useState<{x:number;y:number}|null>(null),optionsButton=useRef<HTMLButtonElement>(null),header=useRef<HTMLDivElement>(null),keepHeaderReading=useRef<()=>boolean>(()=>false),lastHeaderHeight=useRef<number|null>(null)
 const sharedSocial=useContext(ChannelSocialContext)
 const localSocial=useCatalog<SocialElement>('messenger.social',!sharedSocial,event=>event.channel==='channel:changed',80,{includeDisabled:true})
 const social=sharedSocial?.value??localSocial.value,sourcesReady=sharedSocial?.ready??localSocial.ready
 const source=sourceId?social.find(item=>item.id===sourceId):undefined,title=source?.name??channel.name,displayKind=source?.platform??channel.kind,displayAvatar=sourceId?source?.avatar:channel.avatar
 useEffect(()=>{if(source&&source.channelId!==channel.id)void api.call('view.open',{kind:'messages',sourceId:source.id})},[source?.channelId,channel.id])
 const messengerActions=useMessengerActions()!,messengerUI=useMessengerUI()!,messengerMeta=useMessengerMeta()!
 const [input,setInput]=useState(''),[query,setQuery]=useState(''),[searching,setSearching]=useState(false),[saved,setSaved]=useState(false),[manager,setManager]=useState<{sourceId?:string}|null>(null),[revealed,setRevealed]=useState<ChannelPost|null>(null),[jumpError,setJumpError]=useState(''),[away,setAway]=useState(false),[markingLatest,setMarkingLatest]=useState(false),[latestError,setLatestError]=useState('')
 const latestSequence=useRef(0),scrollRaf=useRef(0),smoothToBottom=useRef(false),smoothTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),progressTrack=useRef<HTMLDivElement>(null),progressFill=useRef<HTMLSpanElement>(null)
 const sectionRef=useRef<HTMLElement>(null),search=useRef<HTMLInputElement>(null),feed=useRef<HTMLDivElement>(null),viewport=useRef<MessageViewportHandle|null>(null),following=useRef(true),positioned=useRef(false),jumping=useRef(false),jumpSequence=useRef(0),revealController=useRef<AbortController|null>(null),jumpHighlightCleanupRef=useRef<(()=>void)|null>(null)
 const surfaceVisible=useIsMessageSurfaceVisible(feed),{visible:viewSurfaceVisible,activationEpoch:viewActivationEpoch}=useMessageSurfaceState(sectionRef),[jumpRetryTick,setJumpRetryTick]=useState(0),viewSurfaceVisibleRef=useRef(viewSurfaceVisible);viewSurfaceVisibleRef.current=viewSurfaceVisible
 const closeSearch=()=>{setSearching(false);setInput('');setQuery('')}
 const [readPositioned,setReadPositioned]=useState(false),[unreadBoundary,setUnreadBoundary]=useState<string|null>(null),earlierRequested=useRef(false)
 const feedKey=sourceId?'source:'+sourceId:'channel:'+channel.id,savedView=messengerUI.channelViews[feedKey]
 const [view,setView]=useState<ChannelFeedView>(savedView?.view??'conversation'),[selectedSources,setSelectedSources]=useState<string[]>(savedView?.sourceIds??(sourceId?[sourceId]:[])),[previousSources,setPreviousSources]=useState<string[]>(savedView?.previousSourceIds??[]),viewRef=useRef<ChannelFeedView>(savedView?.view??'conversation'),viewPositions=useRef({conversation:0,board:0,posts:0}),restoreView=useRef(false)
 const zoom=usePostsZoom(feed,view==='posts',feedKey,savedView?.postsScale??1,postsScale=>messengerActions.rememberChannelView(feedKey,{view:viewRef.current,sourceIds:selectedSources,previousSourceIds:previousSources,postsScale}))
 const fitHeader=useCallback((measuredHeight?:number)=>{
  const node=header.current;if(!node)return
  const height=measuredHeight!==undefined&&measuredHeight>0?Math.round(measuredHeight):node.offsetHeight
  if(lastHeaderHeight.current===height)return
  const prevHeight=lastHeaderHeight.current
  lastHeaderHeight.current=height
  const area=feed.current,top=area?.scrollTop??0,oldHeight=prevHeight??(parseFloat(node.parentElement?.style.getPropertyValue('--channel-header-height')||'0')||0),preserve=prevHeight!==null&&top>oldHeight&&keepHeaderReading.current()
  node.parentElement?.style.setProperty('--channel-header-height',height+'px')
  if(area&&preserve)area.scrollTop=top+height-oldHeight
 },[])
 const availableSources=useMemo(()=>social.filter(item=>item.channelId===channel.id&&(item.enabled||item.id===sourceId)),[social,channel.id,sourceId]),selectedSourceId=selectedSources.length===1?selectedSources[0]:undefined
 const current=channel,history=useChannelPosts(channel.id,query,saved,feed,selectedSources),conversation='channel:'+channel.id,filtered=!!query||saved
 useChatTargetJump(conversation,feed)
 const timeline=useMemo(()=>[...history.posts,...(revealed&&!history.posts.some(post=>post.id===revealed.id)?[revealed]:[])].map(post=>({id:post.id,time:post.publishedAt,post})).sort((a,b)=>a.time-b.time||(a.id<b.id?-1:a.id>b.id?1:0)),[history.posts,revealed])
 const documentAlbums=useMemo(()=>{const albums=new Map<string,ChannelPost[]>();for(const entry of timeline){const post=entry.post;if(post?.telegram?.groupId&&post.files?.length){const key=post.sourceId+'/'+post.telegram.groupId;albums.set(key,[...(albums.get(key)??[]),post])}}for(const posts of albums.values())posts.sort((a,b)=>a.externalId.localeCompare(b.externalId,undefined,{numeric:true}));return albums},[timeline])
 const displayedTimeline=useMemo(()=>timeline.filter(entry=>!entry.post?.telegram?.groupId||!entry.post.files?.length||documentAlbums.get(entry.post.sourceId+'/'+entry.post.telegram.groupId)?.[0].id===entry.id),[timeline,documentAlbums])
 const postItems=useMemo(()=>timeline.flatMap(entry=>entry.post?[entry.post]:[]),[timeline])
 const timelineIds=useMemo(()=>timeline.map(entry=>entry.id),[timeline])
 const modalBlocked=!!(detailId||contextDrawer||profile||manager||accessOpen||triggersOpen||workspaceOpen||options||messengerUI.library||messengerUI.forward||messengerUI.replyTarget)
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
  posts:view==='posts'?history.posts:postItems,
  sessions:store.sessions,
  enabled:viewSurfaceVisible&&!modalBlocked,
  onOpenPost:post=>{if(viewRef.current==='board')setDetailId(post.id);else setContextDrawer({id:post.id})},
  onChanged:changed,
  prepareReply:messengerActions.prepareReply,
 })
 useLayoutEffect(()=>{if(!viewSurfaceVisible){jumpHighlightCleanupRef.current?.();jumpHighlightCleanupRef.current=null;triage.clearFocus();setDetailId(null);setContextDrawer(null);setOptions(null);setAccessOpen(false);setTriggersOpen(null);setWorkspaceOpen(false);setProfile(null);setManager(null)}},[viewSurfaceVisible,triage.clearFocus])
 const reading=useChannelReading(channel.id,feed,timelineIds,(view==='conversation'&&readPositioned||view==='posts'||view==='board'&&!detailId)&&!contextDrawer&&!history.loading&&!filtered&&!searching&&!profile&&!manager&&!accessOpen&&!triggersOpen&&!workspaceOpen&&!options&&!messengerUI.library&&!messengerUI.forward&&!messengerUI.replyTarget&&!jumping.current)
 const scopeSources=useMemo(()=>{const ids=new Set(selectedSources);return availableSources.filter(source=>ids.has(source.id))},[availableSources,selectedSources])
 const scopeSummary=selectedSources.length?{unreadCount:scopeSources.reduce((sum,source)=>sum+source.unreadCount,0),firstUnread:scopeSources.find(source=>source.firstUnread&&!timeline.some(entry=>entry.id===source.firstUnread!.id))?.firstUnread??scopeSources.find(source=>source.firstUnread)?.firstUnread}:current
 const firstUnread=timeline.find(entry=>reading.entries.get(entry.id)?.state==='unread')?.id
 const readingKey=conversation+'/timeline/'+JSON.stringify([...selectedSources].sort()),savedReading=useMemo(()=>readingPosition(readingKey),[readingKey])
 const readingMemory=useReadingPosition({identity:view==='conversation'&&!filtered?readingKey:undefined,initial:savedReading,ready:viewSurfaceVisible&&sourcesReady&&!history.loading&&!history.more&&reading.ready,items:timeline,root:feed,viewport,skip:restoreView.current&&positioned.current||messengerUI.jump?.conversation===conversation,onRestore:value=>{positioned.current=true;following.current=value;setUnreadBoundary(firstUnread??null);setReadPositioned(true)}})
 // ResizeObserver retains its callback; read the current navigation state without competing with restore/latest.
 keepHeaderReading.current=()=>view==='conversation'&&!filtered&&positioned.current&&!following.current&&!jumping.current&&!earlierRequested.current&&!restoreView.current&&!readingMemory.restoring
 const cancelSmooth=()=>{smoothToBottom.current=false;if(smoothTimer.current){clearTimeout(smoothTimer.current);smoothTimer.current=undefined}}
 const takeReadingControl=()=>{if(view!=='conversation')return;cancelSmooth();readingMemory.cancelRestore();positioned.current=true;setReadPositioned(true)}
 const dividerId=unreadBoundary?reading.entries.get(unreadBoundary)?.state==='unread'?unreadBoundary:undefined:!positioned.current?firstUnread:undefined,earlierUnread=!!scopeSummary?.firstUnread&&!timeline.some(entry=>entry.id===scopeSummary.firstUnread!.id)&&(!!history.cursor)
 const earlierCount=Math.max(0,(scopeSummary?.unreadCount??0)-timeline.filter(entry=>reading.entries.get(entry.id)?.state==='unread').length),loadingEarlier=history.more||earlierRequested.current&&!reading.ready
 const chooseSources=(ids:string[],previous=previousSources)=>{latestSequence.current++;setLatestError('');setMarkingLatest(false);triage.clearFocus();setSelectedSources(ids);setPreviousSources(previous);setRevealed(null);setDetailId(null);following.current=true;positioned.current=false;setReadPositioned(false);setUnreadBoundary(null);viewPositions.current={conversation:0,board:0,posts:0};messengerActions.rememberChannelView(feedKey,{view,sourceIds:ids,previousSourceIds:previous});feed.current?.scrollTo({top:0,behavior:'instant'})}
 const toggleAll=()=>selectedSources.length?chooseSources([],selectedSources):chooseSources(previousSources.filter(id=>availableSources.some(source=>source.id===id)))
 useEffect(()=>{if(sourcesReady&&selectedSources.some(id=>!availableSources.some(source=>source.id===id)))chooseSources(selectedSources.filter(id=>availableSources.some(source=>source.id===id)))},[sourcesReady,availableSources])
 const refreshFeed=async()=>{if(view==='conversation'||refreshing||history.loading)return;setRefreshing(true);try{await history.refresh(true);feed.current?.scrollTo({top:0,behavior:'instant'})}finally{setRefreshing(false)}}
 const latest=(smooth=false)=>{
  following.current=true;setAway(false)
  const el=feed.current;if(!el)return
  const behavior=smooth?smoothBehavior():'instant'
  if(behavior==='smooth'){
   viewport.current?.cancelNavigation()
   smoothToBottom.current=true
   if(smoothTimer.current)clearTimeout(smoothTimer.current)
   smoothTimer.current=setTimeout(()=>{smoothToBottom.current=false;smoothTimer.current=undefined},900)
   el.scrollTo({top:el.scrollHeight,behavior})
  }else{
   cancelSmooth()
   if(viewport.current?.managed)viewport.current.scrollToEnd()
   else el.scrollTo({top:el.scrollHeight,behavior})
  }
 }
 const readLatest=async(scroll=true,passive=false,smooth=false)=>{
  if(scroll)latest(smooth)
  if(filtered||searching||view!=='conversation'||markingLatest||history.loading||history.more)return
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
 const bottomReadError=useReadAtBottom(feed,channel.id+'\n'+view+'\n'+selectedSources.join(','),view==='conversation'&&!filtered&&!searching&&!history.loading&&!history.more&&!profile&&!manager&&!accessOpen&&!triggersOpen&&!workspaceOpen&&!options&&!detailId&&!contextDrawer&&!messengerUI.library&&!messengerUI.forward&&!jumping.current&&!!(scopeSummary?.unreadCount||messengerMeta.state.conversations[conversation]?.unread),passive=>readLatest(false,passive))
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
  latestSequence.current++;setLatestError('');setMarkingLatest(false);triage.clearFocus()
  viewPositions.current[viewRef.current]=feed.current?.scrollTop??0;viewRef.current=next;following.current=false;restoreView.current=true;setView(next);messengerActions.rememberChannelView(feedKey,{view:next,sourceIds:selectedSources,previousSourceIds:previousSources});setAway(false)
 },[triage.clearFocus,feedKey,messengerActions,previousSources,selectedSources])
 useLayoutEffect(()=>{const el=feed.current;if(!restoreView.current||!el)return;restoreView.current=false;el.scrollTop=viewPositions.current[view];if(view==='conversation')setAway(el.scrollHeight-el.clientHeight-el.scrollTop>80)},[view])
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
    badge:'Bots',
    keywords:'saved bookmark articles channel 收藏 频道',
    run:()=>{setSaved(v=>!v);setRevealed(null);following.current=true},
   },
   {
    id:sourceKey+':view-cycle',
    title:view==='board'?(isZh?`切换「${title}」为对话流视图`:`Switch ${title} to Stream view`):(isZh?`切换「${title}」为看板视图`:`Switch ${title} to Board view`),
    icon:'layout',
    badge:'Bots',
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
    badge:'Bots',
    keywords:'sources authors rss subscribe 订阅 作者',
    run:()=>setManager({}),
   },
  ])
 },[viewSurfaceVisible,channel.id,channel.name,title,saved,view,isZh,changeView])

 useEffect(()=>{
  const listener=(event:KeyboardEvent)=>{
   const el=sectionRef.current
   if(!viewSurfaceVisibleRef.current||!el||!el.isConnected||el.closest('[hidden], [inert], [data-view-frozen="true"]')||(el.closest('.message-view')&&document.documentElement.dataset.presentation&&document.documentElement.dataset.presentation!=='messages'))return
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

 useLayoutEffect(()=>{
  if(!viewSurfaceVisible)return
  const target=messengerUI.jump
  if(target?.conversation!==conversation)return
  let frame=0,cancelled=false,attempts=0
  const scheduleRetry=()=>{
   if(cancelled||frame)return
   const poll=()=>{
    frame=0
    if(cancelled)return
    if(isSurfaceNodeActive(sectionRef.current)){viewSurfaceVisibleRef.current=true;setJumpRetryTick(tick=>tick+1);return}
    if(++attempts<20)frame=requestAnimationFrame(poll)
   }
   frame=requestAnimationFrame(poll)
  }
  if(!isSurfaceNodeActive(sectionRef.current)){
   scheduleRetry()
   return()=>{cancelled=true;if(frame)cancelAnimationFrame(frame)}
  }
  void reveal(target.id,target.quote).then(completed=>{
   if(cancelled)return
   if(completed)messengerActions.setJump(previous=>previous===target?null:previous)
   else scheduleRetry()
  })
  return()=>{cancelled=true;if(frame)cancelAnimationFrame(frame)}
 },[messengerUI.jump,conversation,viewSurfaceVisible,viewActivationEpoch,jumpRetryTick])
 useLayoutEffect(()=>{
  if(!viewSurfaceVisible||view!=='conversation'||!sourcesReady||history.loading||history.more||!reading.ready||readingMemory.restoring||filtered||jumping.current||messengerUI.jump?.conversation===conversation)return
  if(!positioned.current||earlierRequested.current){
   const target=firstUnread
   if(target&&displayedTimeline.length>CHANNEL_VIRTUALIZE_THRESHOLD&&viewport.current?.managed){
    const controller=new AbortController();following.current=false
    void viewport.current.scrollToMessage(target,{block:'start',signal:controller.signal}).then(row=>{
     const el=feed.current;if(controller.signal.aborted||!row||!el)return
     const marker=row.closest('.message-viewport-row')?.querySelector('[data-channel-unread]')??el.querySelector<HTMLElement>(`[data-channel-unread="${CSS.escape(target)}"]`)
     const previous=marker?marker.previousElementSibling:null,node=previous?.matches('.message-date')?previous:marker||row
     const scale=el.getBoundingClientRect().height/el.offsetHeight||1
     el.scrollTop+=(node.getBoundingClientRect().top-el.getBoundingClientRect().top)/scale-(header.current?.offsetHeight??0)
     setUnreadBoundary(target);setAway(el.scrollHeight-el.clientHeight-el.scrollTop>80)
     earlierRequested.current=false;positioned.current=true;setReadPositioned(true)
    })
    return()=>controller.abort()
   }
   const marker=target&&feed.current?.querySelector<HTMLElement>(`[data-channel-unread="${CSS.escape(target)}"]`),row=target&&feed.current?.querySelector<HTMLElement>(`[data-chat-item="${CSS.escape(target)}"]`),previous=marker?marker.previousElementSibling:null,node=previous?.matches('.message-date')?previous:marker||row
   if(node&&feed.current){following.current=false;const scale=feed.current.getBoundingClientRect().height/feed.current.offsetHeight||1;feed.current.scrollTop+=(node.getBoundingClientRect().top-feed.current.getBoundingClientRect().top)/scale-(header.current?.offsetHeight??0);setUnreadBoundary(target!);setAway(feed.current.scrollHeight-feed.current.clientHeight-feed.current.scrollTop>80)}else if(!positioned.current)latest()
   earlierRequested.current=false;positioned.current=true;setReadPositioned(true)
  }else if(following.current)latest()
 },[viewSurfaceVisible,view,timeline,displayedTimeline.length,sourcesReady,history.loading,history.more,reading.ready,readingMemory.restoring,firstUnread,filtered,messengerUI.jump])
 useEffect(()=>{const el=feed.current;if(!el||view!=='conversation')return;const observer=new ResizeObserver(()=>{if(following.current&&!jumping.current)latest()});observer.observe(el);return()=>observer.disconnect()},[view])
 useLayoutEffect(()=>()=>{jumpHighlightCleanupRef.current?.();jumpHighlightCleanupRef.current=null;messengerActions.setJump(previous=>previous?.conversation===conversation?null:previous)},[conversation,messengerActions.setJump])
 useEffect(()=>()=>{if(scrollRaf.current)cancelAnimationFrame(scrollRaf.current);cancelSmooth();latestSequence.current++;jumpSequence.current++;revealController.current?.abort()},[conversation])
 const applyStreamJumpHighlight=useCallback((node:HTMLElement,id:string,body:string,quote?:MessageQuote)=>{
  jumpHighlightCleanupRef.current?.()
  node.dataset.messageJump='true'
  node.dataset.replyHighlight='true'
  const stopTrace=consumePendingTraceFlash(conversation,id)?triggerTraceFlashOnElement(node):()=>{}
  const stopQuote=quote&&node.querySelector('[data-quote-text]')?highlightQuote(node,body,quote):()=>{}
  const timer=setTimeout(()=>{
   if(node.isConnected){delete node.dataset.messageJump;delete node.dataset.replyHighlight}
   stopQuote()
   if(jumpHighlightCleanupRef.current===cleanup)jumpHighlightCleanupRef.current=null
  },2400)
  const cleanup=()=>{
   clearTimeout(timer)
   stopTrace()
   stopQuote()
   if(node.isConnected){delete node.dataset.messageJump;delete node.dataset.replyHighlight}
  }
  jumpHighlightCleanupRef.current=cleanup
 },[conversation])
 const selectedSourcesRef=useRef(selectedSources);selectedSourcesRef.current=selectedSources
 const filteredRef=useRef(filtered);filteredRef.current=filtered
 const displayedTimelineRef=useRef(displayedTimeline);displayedTimelineRef.current=displayedTimeline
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
    if(!viewport.current?.managed||displayedTimelineRef.current.length<=CHANNEL_VIRTUALIZE_THRESHOLD)node.scrollIntoView({block:'center',behavior:smoothBehavior()})
    positioned.current=true;setReadPositioned(true);applyStreamJumpHighlight(node,id,post.body,quote)
   }
  }catch(cause){if(sequence===jumpSequence.current)setJumpError((cause as Error).message)}finally{if(sequence===jumpSequence.current)jumping.current=false}
 }
 /** Non-destructive quote/reference jump: opens an in-place slide-over drawer whenever a view mode or author/search filter is active, preserving the user's current Board/Posts stream and selected authors. */
 const reveal=async(id:string,quote?:MessageQuote):Promise<boolean>=>{
  if(!viewSurfaceVisibleRef.current||!isSurfaceNodeActive(sectionRef.current))return false
  jumpHighlightCleanupRef.current?.();jumpHighlightCleanupRef.current=null
  const sequence=++jumpSequence.current;revealController.current?.abort();const controller=new AbortController();revealController.current=controller;setJumpError('')
  try{
   const post=await api.call<ChannelPost>('channel.post',{id})
   if(sequence!==jumpSequence.current)return false
   if(!viewSurfaceVisibleRef.current||!isSurfaceNodeActive(sectionRef.current))return false
   if(post.channelId!==channel.id){void messengerActions.navigate({conversation:'channel:'+post.channelId,id,quote});return true}
   const inUnfilteredConversation=viewRef.current==='conversation'&&selectedSourcesRef.current.length===0&&!filteredRef.current
   const alreadyVisibleInStream=inUnfilteredConversation&&displayedTimelineRef.current.some(entry=>entry.id===id)
   if(!alreadyVisibleInStream){
    setDetailId(null)
    setContextDrawer({id:post.id,quote})
    return true
   }
   setDetailId(null)
   setContextDrawer(null)
   const currentStreamEntry=displayedTimelineRef.current.find(entry=>entry.id===id)
   if(currentStreamEntry&&currentStreamEntry.post.body!==post.body){
    history.changed(id,post)
    setRevealed(post)
    await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()))
    if(sequence!==jumpSequence.current||!viewSurfaceVisibleRef.current||!isSurfaceNodeActive(sectionRef.current))return false
   }
   following.current=false;jumping.current=true
   try{
    const node=viewport.current?.managed&&displayedTimelineRef.current.length>CHANNEL_VIRTUALIZE_THRESHOLD
     ?await viewport.current.scrollToMessage(id,{block:'center',signal:controller.signal})
     :feed.current?.querySelector<HTMLElement>(`[data-chat-item="${CSS.escape(id)}"]`)
    if(sequence!==jumpSequence.current)return false
    if(!viewSurfaceVisibleRef.current||!isSurfaceNodeActive(sectionRef.current))return false
    if(node){
     if(!viewport.current?.managed||displayedTimelineRef.current.length<=CHANNEL_VIRTUALIZE_THRESHOLD)node.scrollIntoView({block:'center',behavior:smoothBehavior()})
     positioned.current=true;setReadPositioned(true);applyStreamJumpHighlight(node,id,post.body,quote)
    }else{
     setContextDrawer({id:post.id,quote})
    }
    return true
   }finally{if(sequence===jumpSequence.current)jumping.current=false}
  }catch(cause){if(sequence===jumpSequence.current&&viewSurfaceVisibleRef.current){consumePendingTraceFlash(conversation,id);setJumpError((cause as Error).message);return true}return false}
 }
 const loadEarlierUnread=async()=>{earlierRequested.current=true;following.current=false;setReadPositioned(false);if(history.cursor)await history.loadMore()}
 const loadEarlier=()=>{if(view!=='conversation'||!positioned.current||jumping.current||!history.cursor||history.loading||history.more||history.error)return;following.current=false;void history.loadMore()}
 const activeSingleSource=selectedSources.length===1?availableSources.find(item=>item.id===selectedSources[0]):undefined
 const quotePosts=useMemo(()=>(view==='posts'?history.posts:postItems).map(post=>({id:post.id,source:post.body,title:post.title,authorName:formatChannelAuthor(post.plugin,post.authorName||post.sourceName),channelId:post.channelId,url:post.url||undefined})),[view,history.posts,postItems])
 const handleChannelQuote=useCallback((id:string,quote:MessageQuote)=>{const post=(view==='posts'?history.posts:postItems).find(entry=>entry.id===id);if(!post)return;messengerActions.setReplyTarget({conversation,id:post.id,quote,text:[post.title,post.body,post.url].filter(Boolean).join('\n\n'),images:postPhotos(post).length})},[view,history.posts,postItems,conversation,messengerActions])
 const jumpUnread=scopeSummary?.unreadCount??0
 const showJump=away
 const subscriberLabel=current.subscriberCount?uiText('{0} subscribers',[compactCount(current.subscriberCount)]):uiText(current.kind==='reddit'?'{0} sources':current.sourceCount===1?'{0} author':'{0} authors',[current.sourceCount])
 return <section ref={sectionRef} className={'message-conversation channel-conversation'+(current.engine?.kind==='external'&&current.engine.fileStorage?' telegram-document-channel':'')} data-channel-triage-root="true" data-channel-id={channel.id} data-feed-view={view} aria-label={uiText('Channel {0}',[title])}>
  <TelegramWallpaper className="channel-wallpaper" settings={store.preferences?.messageWallpaper} dark={['black','space','midnight','sage'].includes(store.preferences?.viewAppearance?.messages?.theme??store.preferences?.theme??'')}/>
  <FloatingScrollDate scrollRef={feed} active={view==='conversation'} className="is-channel"/>
  <div ref={header} className="channel-reader-header" onPointerDownCapture={event=>handleTelegramRipplePointerDown(event,'.channel-view-switch > button, .message-thread-actions button')} onClickCapture={event=>handleTelegramRippleClick(event,'.channel-view-switch > button, .message-thread-actions button')}>
  <header className="message-thread-header"><button className="message-back" aria-label={uiText('Back to conversations')} onClick={onBack}><Icon name="arrow-left"/></button><div className="message-person channel-person"><button type="button" className="channel-header-avatar" aria-label={uiText('Channel information')} onClick={()=>setProfile({})}><ChannelAvatar kind={channel.kind} avatar={channel.avatar} name={channel.name}/></button><span><strong>{activeSingleSource?activeSingleSource.name:channel.name}</strong><small className="channel-header-subtitle"><span>{activeSingleSource?`${channelPlatform(activeSingleSource.platform)} · ${activeSingleSource.locator}`:subscriberLabel}</span>{current.postCount>0&&<><b>·</b><span>{uiText(current.postCount===1?'{0} post':'{0} posts',[current.postCount])}</span></>}{jumpUnread>0&&<><b>·</b><span className="channel-header-unread">{uiText('{0} unread',[compactCount(jumpUnread)])}</span></>}</small></span></div><ChannelViewSwitch value={view} onChange={changeView}/><div className="message-thread-actions"><button aria-label={uiText('Search channel')} aria-pressed={searching} title={uiText('Search channel')} onClick={()=>searching?closeSearch():setSearching(true)}><Icon name="search"/></button><button aria-label={uiText('Saved articles')} aria-pressed={saved} title={uiText('Saved articles')} onClick={()=>{setSaved(!saved);setRevealed(null);following.current=true}}><Icon name="bookmark"/></button><span className="channel-header-trigger-slot"><button type="button" data-channel-event-triggers={channel.id} aria-label={uiText('Real-time event triggers')} title={uiText('Real-time event triggers')} onClick={()=>setTriggersOpen({sourceId:activeSingleSource?.id})}><Icon name="radio-tower"/></button></span><button ref={optionsButton} aria-label={uiText('Channel options')} title={uiText('Channel options')} aria-haspopup="menu" aria-expanded={!!options} onClick={event=>{const box=event.currentTarget.getBoundingClientRect();setOptions(options?null:{x:box.right-256,y:box.bottom+8})}}><Icon name={refreshing?'loading':'settings-gear'}/></button></div><div ref={progressTrack} className="reading-progress-track" aria-hidden="true"><span ref={progressFill} className="reading-progress-fill"/></div></header>
  {availableSources.length>0&&<ChannelSourceTabs channelId={channel.id} sources={availableSources} values={selectedSources} onChange={chooseSources} onAll={toggleAll} onAuthor={handleAuthor}/>}
  {view==='conversation'&&!filtered&&earlierUnread&&<div className="channel-earlier-unread"><span><Icon name="mail"/>{uiText(scopeSummary?.unreadCount===1?'{0} unread update':'{0} unread updates',[scopeSummary?.unreadCount??0])}</span><button disabled={loadingEarlier||!reading.ready} onClick={()=>void loadEarlierUnread()}>{uiText(loadingEarlier?'Loading…':'Load earlier unread ({0})',[earlierCount||(scopeSummary?.unreadCount??0)])}<Icon name="arrow-up"/></button></div>}
  {searching&&<label className="channel-feed-search"><Icon name="search"/><input ref={search} value={input} aria-label={uiText('Search channel articles')} placeholder={uiText('Search articles…')} onChange={event=>{setInput(event.target.value);setRevealed(null);following.current=true}} onKeyDown={event=>{if(event.key==='Escape'&&!isImeComposing(event))closeSearch()}}/><button aria-label={uiText('Close search')} onClick={closeSearch}><Icon name="close"/></button></label>}
  {(history.error||reading.error||jumpError||latestError||bottomReadError.error)&&<p className="channel-inline-error" role="alert"><span>{uiText(history.error||reading.error||jumpError||latestError||bottomReadError.error)}</span><button onClick={()=>{if(latestError)void readLatest(true,false,true);else{void history.retry();reading.refresh()}}}>{uiText('Retry')}</button></p>}
  </div>
  <div className={'channel-feed '+(view==='board'?'channel-post-feed':view==='posts'?'channel-posts-timeline-feed':'channel-timeline group-transcript')} ref={feed} data-reading-key={view==='conversation'&&!filtered?readingKey:undefined} tabIndex={0} aria-label={uiText('Channel messages')} aria-busy={history.loading} onPointerDown={takeReadingControl} onTouchMove={event=>{if(event.touches.length===1)takeReadingControl()}} onKeyDown={event=>{if(['ArrowUp','ArrowDown','PageUp','PageDown','Home','End'].includes(event.key)){takeReadingControl();if(['ArrowUp','PageUp','Home'].includes(event.key))following.current=false;else if(event.key==='End')following.current=true}}} onWheel={event=>{if(view==='conversation'&&event.deltaY){takeReadingControl();if(event.deltaY<0){following.current=false;if((feed.current?.scrollTop??Infinity)<120)loadEarlier()}}}} onScroll={()=>{if(scrollRaf.current)return;scrollRaf.current=requestAnimationFrame(()=>{scrollRaf.current=0;const el=feed.current;if(!el)return;const maxScroll=Math.max(0,el.scrollHeight-el.clientHeight);if(progressTrack.current&&progressFill.current){const active=maxScroll>120&&el.scrollTop>10;progressTrack.current.dataset.active=active?'true':'false';if(active)progressFill.current.style.transform=`scaleX(${Math.min(1,Math.max(0,el.scrollTop/maxScroll))})`}if(view!=='conversation')return;const gap=maxScroll-el.scrollTop;if(smoothToBottom.current){if(gap<12){cancelSmooth();following.current=true;setAway(false);readingMemory.remember()}return}if(positioned.current&&!jumping.current)following.current=gap<5;setAway(gap>80);readingMemory.remember();if(el.scrollTop<120)loadEarlier()})}}>
   {view==='conversation'&&history.cursor&&<div className="channel-earlier"><button className="channel-load-more" disabled={history.loading||history.more} onClick={()=>{following.current=false;void history.loadMore()}}>{uiText(history.more?'Loading…':'Load earlier articles')}</button></div>}
   {!(view==='conversation'?timeline.length:history.posts.length)&&<div className="channel-feed-empty hub-empty-state"><ChannelAvatar kind={displayKind} avatar={displayAvatar} name={title} social={!!sourceId}/><h2>{uiText(history.loading?'Loading articles…':query?'No matching articles':saved?'Save something worth keeping':'Your next discovery starts here')}</h2><p>{uiText(query?'Try another phrase.':saved?'Save an article to keep a local copy.':'New articles from your followed authors will appear here.')}</p>{!history.loading&&!saved&&!query&&<button onClick={()=>setManager({})}><Icon name="person"/>{uiText('Manage authors')}</button>}</div>}
   {view==='posts'&&<ChannelPostsTimeline scrollRef={feed} posts={history.posts} sourceAvatar={channel.avatar} loading={history.loading||history.more} canLoadMore={!!history.cursor} onMore={()=>void history.loadMore()} onRefresh={()=>void refreshFeed()} onChanged={changed} onAuthor={handleAuthor}/>}
   {view==='board'&&postItems.length>0&&<ChannelPostFeed posts={postItems} sourceAvatar={channel.avatar} onOpen={post=>setDetailId(post.id)} onAuthor={handleAuthor} onChanged={changed}/>}
   {view==='board'&&history.cursor&&<button className="channel-load-more" disabled={history.loading||history.more} onClick={()=>void history.loadMore()}>{uiText(history.more?'Loading…':'Load earlier articles')}</button>}
   {view==='conversation'&&<MessageViewport items={displayedTimeline} scrollRef={feed} apiRef={viewport} enabled={view==='conversation'} renderAllBelow={CHANNEL_VIRTUALIZE_THRESHOLD} following={()=>following.current} onProgrammaticScroll={()=>{}} renderItem={(entry,index)=><Fragment key={entry.id}>{(!index||new Date(displayedTimeline[index-1].time).toDateString()!==new Date(entry.time).toDateString())&&<MessageDate value={entry.time}/>}{entry.id===(earlierRequested.current?firstUnread:dividerId)&&<div data-channel-unread={entry.id}><UnreadDivider/></div>}<div className="channel-news-item" data-chat-item={entry.id} data-post-time={entry.time}><ChannelNewsCard post={entry.post} album={entry.post.telegram?.groupId?documentAlbums.get(entry.post.sourceId+'/'+entry.post.telegram.groupId):undefined} sourceAvatar={channel.avatar} onAuthor={handleAuthor} onChanged={getChangedHandler(entry.id)}/><span className="reply-seen-marker" data-channel-read={entry.id} aria-hidden="true"/></div></Fragment>}/>}
  </div>
  <QuoteSelection container={feed} messages={quotePosts} conversation={conversation} sourceTitle={channel.name} identity={feedKey+':'+view} enabled={surfaceVisible&&view!=='board'&&!detailId&&!contextDrawer&&!profile&&!manager&&!accessOpen&&!triggersOpen&&!workspaceOpen&&!messengerUI.library&&!messengerUI.forward&&!messengerUI.replyTarget} onQuote={handleChannelQuote}/>
  <div className="channel-reader-controls" hidden={view!=='conversation'} onPointerDownCapture={event=>handleTelegramRipplePointerDown(event,'.channel-jump-latest')} onClickCapture={event=>handleTelegramRippleClick(event,'.channel-jump-latest')}>
  <button className="channel-jump-latest" data-visible={showJump?'true':'false'} aria-hidden={!showJump||undefined} tabIndex={showJump?0:-1} disabled={!showJump||markingLatest||history.loading||history.more} aria-busy={markingLatest||history.loading||history.more} aria-label={uiText('Latest messages')} title={uiText('Latest messages')} onClick={()=>void readLatest(true,false,true)}>{jumpUnread>0&&<span className="channel-jump-badge" aria-hidden="true">{compactCount(jumpUnread)}</span>}<Icon name={markingLatest?'loading':'arrow-down'}/></button>
  {filtered&&<div className="channel-filter-note"><button onClick={()=>{setInput('');setQuery('');setSaved(false);following.current=true}}><Icon name="arrow-left"/>{uiText('Back to channel conversation')}</button></div>}

  </div>
  {viewSurfaceVisible&&view==='board'&&detailId&&!contextDrawer&&<ChannelPostDetail key={detailId} id={detailId} channelId={channel.id} sourceId={selectedSourceId} sourceAvatar={channel.avatar} blocked={!!profile||!!manager||accessOpen||!!triggersOpen||workspaceOpen||!!messengerUI.library||!!messengerUI.forward||!!messengerUI.replyTarget} onClose={()=>setDetailId(null)} onChanged={post=>changed(detailId,post)} onAuthor={handleAuthor}/>}
  {viewSurfaceVisible&&contextDrawer&&<ChannelPostDetail key={'drawer:'+contextDrawer.id} id={contextDrawer.id} channelId={channel.id} presentation="drawer" quote={contextDrawer.quote} sourceAvatar={channel.avatar} blocked={!!profile||!!manager||accessOpen||!!triggersOpen||workspaceOpen||!!messengerUI.library||!!messengerUI.forward||!!messengerUI.replyTarget} onClose={()=>setContextDrawer(null)} onLocateInStream={()=>{const targetId=contextDrawer.id,targetQuote=contextDrawer.quote;setContextDrawer(null);void locateInStream(targetId,targetQuote)}} onChanged={post=>changed(contextDrawer.id,post)} onAuthor={handleAuthor}/>}
  {viewSurfaceVisible&&options&&<MessageMenu anchor={options} trigger={optionsButton.current} label={uiText('Channel options')} className="channel-options-menu" onClose={()=>setOptions(null)}>
   <span className="messenger-menu-label">{channel.name}</span>
   {view!=='conversation'&&<button role="menuitem" disabled={history.loading||refreshing} onClick={()=>{setOptions(null);void refreshFeed()}}><Icon name="refresh"/>{uiText(view==='board'?'Refresh board':'Refresh posts')}</button>}
   <button role="menuitemcheckbox" aria-checked={saved} onClick={()=>{setOptions(null);setSaved(!saved);setRevealed(null);following.current=true}}><Icon name="bookmark"/>{uiText('Saved articles')}</button>
   <button role="menuitem" onClick={()=>{setOptions(null);setWorkspaceOpen(true)}}><Icon name="cloud-download"/>{uiText('Downloaded files')}</button>
   <button role="menuitem" onClick={()=>{setOptions(null);void openChannelFolderInLibrary(channel.id,channel.name)}}><Icon name="folder-library"/>{uiText('Open channel folder in Library')}</button>
   {view==='posts'&&<div className="channel-posts-zoom" role="group" aria-label={uiText('Posts size')}><span>{uiText('Posts size')}</span><button aria-label={uiText('Zoom out posts')} disabled={zoom.value<=.5} onClick={()=>zoom.change(zoom.value-.1)}><Icon name="zoom-out"/></button><button aria-label={uiText('Reset posts size')} title={uiText('Pinch to resize posts')} onClick={()=>zoom.change(1)}>{Math.round(zoom.value*100)}%</button><button aria-label={uiText('Zoom in posts')} disabled={zoom.value>=2} onClick={()=>zoom.change(zoom.value+.1)}><Icon name="zoom-in"/></button></div>}
   <hr/>
   <button role="menuitem" onClick={()=>{setOptions(null);setManager({})}}><Icon name="list-selection"/>{uiText('Manage channels and authors')}</button>
   <button role="menuitem" onClick={()=>{setOptions(null);setTriggersOpen({sourceId:activeSingleSource?.id})}}><Icon name="radio-tower"/>{uiText('Real-time event triggers')}</button>
   <button role="menuitem" onClick={()=>{setOptions(null);setAccessOpen(true)}}><Icon name="person-add"/>{uiText('Channel access')}</button>
   <button role="menuitem" onClick={()=>{setOptions(null);setProfile({})}}><Icon name="info"/>{uiText('Channel information')}</button>
  </MessageMenu>}
  {accessOpen&&<ChannelAdminDialog channel={channel} store={store} onClose={()=>setAccessOpen(false)} onSaved={()=>{}}/>}
  {triggersOpen&&<ChannelEventTriggersDialog channel={channel} store={store} selectedSource={(() => {const src = social.find(item => item.id === (triggersOpen.sourceId ?? activeSingleSource?.id)); return src ? {id: src.id, name: src.name, platform: src.platform, locator: src.locator} : undefined})()} initialWatchAuthor={triggersOpen.watchAuthor} onClose={()=>setTriggersOpen(null)}/>}
  {workspaceOpen&&<ConversationWorkspace channelDownloads conversation={conversation} onClose={()=>setWorkspaceOpen(false)}/>}
  {profile&&<ChannelProfileDialog sourceId={profile.sourceId} channel={channel} onClose={()=>setProfile(null)} onWatchAuthor={profile.sourceId?()=>{const sid=profile.sourceId;setProfile(null);setTriggersOpen({sourceId:sid,watchAuthor:true})}:undefined} onManage={()=>{setManager({sourceId:profile.sourceId});setProfile(null)}}/>}
  {manager&&<ChannelSourcesDialog channelId={channel.id} sourceId={manager.sourceId} onClose={()=>{setManager(null);setRevealed(null)}}/>}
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
