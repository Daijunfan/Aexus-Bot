import {ChannelAvatar,ChannelSocialContext,channelPlatform} from './ChannelAvatar'
import '../styles/message-send.css'
import '../styles/messages.css'
import {formatMessageClock,formatMessageDateTime,formatShortMonthDay} from '../message-time'
import type {SocialElement} from '../../../shared/message-categories'
import {useCatalog} from './useCatalog'
import {useSortableList} from '../chat/useSortableList'
import {handleTelegramRippleClick,handleTelegramRipplePointerDown} from '../chat/telegramRipple'
import {playMessageMotion} from '../chat/surfaceMotion'
import {mergeOrder,orderedKeys,pinnedFirst} from '../../../shared/messenger-order'
import {MessageWallpaper} from '../chat/MessageWallpaper'
import {translate as uiText,useI18n} from '../i18n'
import {useMessengerActions,useMessengerMeta,type MessengerActions,type MessengerMeta} from './useMessenger'
import {MessageMenu,messageContextAnchor} from './MessageMenu'
import {hasVisibleModalDialog} from './TeamViews'
import {conversationKey,plainMessagePreview,type ConversationPreferences} from '../../../shared/messenger'
import {lazy,memo,Suspense,useCallback,useEffect,useMemo,useRef,useState,type MouseEvent as ReactMouseEvent,type ReactNode} from 'react'
import {defaultRangeExtractor,useVirtualizer} from '@tanstack/react-virtual'
import type {Store} from '../../../shared/types'
import {api} from '../api'
import {Icon} from './Icon'
import {CONVERGED_CHANNEL_ID,CONVERGED_CONVERSATION_ID,type ChannelView} from '../../../shared/channels'
import {openHubQuickPeek,registerHubContextActions} from '../navigation/hubActivityStore'
import {openHubEntity} from '../navigation/hubRouter'
import {clientModSymbol,isImeComposing,isPrimaryModEvent} from '../utils/clientPlatform'
import {AllFeedsView} from './AllFeedsView'

const ChannelSourcesDialog=lazy(()=>import('./ChannelSourcesDialog').then(m=>({default:m.ChannelSourcesDialog})))

const NEWS_SIDEBAR_COLLAPSED_KEY='aexus.news.sidebarCollapsed'
const EMPTY_PREFS:ConversationPreferences={}
const SIDEBAR_VIRTUALIZE_THRESHOLD=24

const dateLabel=(value:number|null)=>{if(!value)return '';const date=new Date(value);return date.toDateString()===new Date().toDateString()?formatMessageClock(value):formatShortMonthDay(date)}
const compactUnreadLabel=(count:number)=>count>=1000?`${(count/1000).toFixed(count>=10000?0:1).replace(/\.0$/,'')}K`:String(count)

type NewsEntry=
  |{kind:'source';id:string;key:string;channelId:string;platform:string;enabled:boolean;source:SocialElement;at:number;channel:ChannelView}
  |{kind:'channel';id:string;key:string;platform:ChannelView['kind'];sourceCount:number;at:number;channel:ChannelView}

type NewsRowProps={
  active:boolean
  entry:NewsEntry
  prefs:ConversationPreferences
  current:boolean
  archiveScope:boolean
  language:string
  onRowClick:(entry:NewsEntry,prefs:ConversationPreferences)=>void
  onContext:(event:ReactMouseEvent<HTMLDivElement>,key:string)=>void
  onRestore:(key:string)=>void
  onMenu:(button:HTMLButtonElement,key:string)=>void
  rowRef?:(node:Element|null)=>void
  dataIndex?:number
}

const NewsChannelRow=memo(function NewsChannelRow({
  entry,prefs,current,archiveScope,onRowClick,onContext,onRestore,onMenu,rowRef,dataIndex,
}:NewsRowProps){
  const source=entry.kind==='source'?entry.source:undefined
  const channel=entry.channel
  const timestamp=Math.max(channel.lastPost?.publishedAt??0,channel.lastMessage?.createdAt??0)||null
  const title=channel.name
  const unreadCount=channel.unreadCount??0
  const unread=!!prefs.unread||unreadCount>0
  const snippet=channel.lastMessage&&channel.lastMessage.createdAt>=(channel.lastPost?.publishedAt??0)
    ?<><b className="message-snippet-author">{channel.lastMessage.author?.kind==='operator'?uiText('You'):channel.lastMessage.authorName}: </b>{plainMessagePreview(channel.lastMessage.text)}</>
    :channel.lastPost
      ?<>{channel.lastPost.sourceName&&channel.lastPost.sourceName!==channel.name&&<b className="message-snippet-author">{channel.lastPost.sourceName}: </b>}{plainMessagePreview(channel.lastPost.title)||uiText('New article')}</>
      :source
        ?<>{channelPlatform(source.platform)} · {source.locator}</>
        :<>{uiText(channel.kind==='reddit'?'{0} sources':channel.sourceCount===1?'{0} author':'{0} authors',[channel.sourceCount])}{channel.postCount>0?` · ${uiText(channel.postCount===1?'{0} post':'{0} posts',[channel.postCount])}`:''}</>
  const rowHint=source
    ?`${channelPlatform(source.platform)} · ${source.locator}`
    :`${uiText('Channel')} · ${uiText(channel.kind==='reddit'?'{0} sources':channel.sourceCount===1?'{0} author':'{0} authors',[channel.sourceCount])}`

  return <div ref={rowRef} data-index={dataIndex} role="listitem" className="message-contact-wrap" data-sort-key={entry.key} data-conversation-key={entry.key} data-selected={current?'true':undefined} data-has-menu="true" onContextMenu={event=>onContext(event,entry.key)}>
    <button data-sort-start aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" aria-description={uiText('Drag to reorder. On touch screens, hold before dragging.')} title={rowHint} className={`message-contact${current?' selected':''}`} data-channel={source?undefined:channel.id} data-parent-channel={source?channel.id:undefined} data-source={source?.id} data-unread={unread||undefined} aria-label={uiText('Open channel {0}',[title])} aria-current={current?'true':undefined} onClick={()=>onRowClick(entry,prefs)}>
      <ChannelAvatar kind={channel.kind} avatar={channel.avatar} name={channel.name} social={!!source}/>
      <span className="message-contact-content">
        <span className="message-contact-line">
          <strong>{title}</strong>
          {prefs.pinned&&<Icon name="pinned"/>}
          <time dateTime={timestamp?new Date(timestamp).toISOString():undefined} title={timestamp?formatMessageDateTime(timestamp,true):undefined}>{dateLabel(timestamp)}</time>
        </span>
        <span className="message-contact-line message-contact-preview">
          <span className="message-snippet">{snippet}</span>
          {unread&&<i className="message-unread-dot message-unread-badge" data-unread-count={unreadCount>0?unreadCount:undefined} aria-label={unreadCount>0?uiText(unreadCount===1?'{0} unread update':'{0} unread updates',[unreadCount]):uiText('Unread reminder')}>{unreadCount>0?compactUnreadLabel(unreadCount):uiText('Unread')}</i>}
        </span>
      </span>
    </button>
    {archiveScope&&<button className="message-restore-conversation" aria-label={uiText('Restore {0}',[title])} title={uiText('Move to inbox')} onClick={()=>onRestore(entry.key)}><Icon name="discard"/><span>{uiText('Restore')}</span></button>}
    <button className="message-row-menu" aria-label={uiText('Actions for {0}',[title])} onClick={event=>onMenu(event.currentTarget,entry.key)}><Icon name="ellipsis"/></button>
  </div>
},(prev,next)=>{
  if(!prev.active&&!next.active)return true
  if(prev.active!==next.active||prev.current!==next.current||prev.prefs!==next.prefs||prev.archiveScope!==next.archiveScope||prev.language!==next.language||prev.dataIndex!==next.dataIndex||prev.rowRef!==next.rowRef)return false
  if(prev.entry.kind!==next.entry.kind||prev.entry.key!==next.entry.key||prev.entry.at!==next.entry.at)return false
  if(prev.entry.kind==='channel'&&next.entry.kind==='channel')return prev.entry.channel===next.entry.channel
  if(prev.entry.kind==='source'&&next.entry.kind==='source')return prev.entry.source===next.entry.source&&prev.entry.channel.unreadCount===next.entry.channel.unreadCount&&prev.entry.channel.lastPost===next.entry.channel.lastPost
  return false
})

type Props={
  active?:boolean
  store:Store
  channels:ChannelView[]
  channelId?:string
  sourceId?:string
  onChannel:(id:string,sourceId?:string)=>void|Promise<unknown>
  onRefresh?:()=>void
  children?:ReactNode
}

type InnerProps=Props&{language:string;actions:MessengerActions;meta:MessengerMeta}

const NewsViewInner=memo(function NewsViewInner({
  active=true,language,actions,meta,store,channels,channelId,sourceId,onChannel,onRefresh,children,
}:InnerProps){
  const isZh=language==='zh-CN'
  const stageRef=useRef<HTMLDivElement>(null)
  const search=useRef<HTMLInputElement>(null)
  const [sidebarCollapsed,setSidebarCollapsed]=useState<boolean>(()=>{try{return typeof localStorage!=='undefined'&&localStorage.getItem(NEWS_SIDEBAR_COLLAPSED_KEY)==='1'}catch{return false}})
  const [query,setQuery]=useState('')
  const [scope,setScope]=useState<'all'|'favorites'|'archive'>('all')
  const [unreadOnly,setUnreadOnly]=useState(false)
  const [channelManager,setChannelManager]=useState(false)
  const [listMenu,setListMenu]=useState<{x:number;y:number}|null>(null)
  const [context,setContext]=useState<ReturnType<typeof messageContextAnchor>&{key:string;owner:HTMLElement|null}|null>(null)
  const [error,setError]=useState('')

  const allFeedsActive=!channelId||channelId===CONVERGED_CHANNEL_ID
  const activeKey=allFeedsActive?CONVERGED_CONVERSATION_ID:(sourceId?'source:'+sourceId:conversationKey('channel',channelId!))

  const toggleSidebar=useCallback((force?:boolean)=>{
    setSidebarCollapsed(prev=>{
      const next=typeof force==='boolean'?force:!prev
      if(next===prev)return prev
      try{localStorage.setItem(NEWS_SIDEBAR_COLLAPSED_KEY,next?'1':'0')}catch{}
      const stage=stageRef.current
      if(stage){
        playMessageMotion(stage,[{opacity:.94,transform:next?'translate3d(-6px,0,0)':'translate3d(6px,0,0)'},{opacity:1,transform:'translate3d(0,0,0)'}],140)
      }
      return next
    })
  },[])

  const prevActiveRef=useRef(active)
  useEffect(()=>{
    const wasActive=prevActiveRef.current
    prevActiveRef.current=active
    if(!active&&wasActive){
      setListMenu(null);setContext(null);setChannelManager(false)
    }
  },[active])

  const {value:social,ready:socialReady,error:socialError,refresh:refreshSocial}=useCatalog<SocialElement>('messenger.social',true,event=>event.channel==='channel:changed',80,{includeDisabled:true},active)
  const socialContextValue=useMemo(()=>({value:social,ready:socialReady}),[social,socialReady])

  const preferences=(key:string)=>meta.state.conversations[key]??EMPTY_PREFS
  const update=useCallback((keys:string[],patch:ConversationPreferences)=>{
    void actions.conversations(keys,patch).then(ok=>{
      if(ok){
        setContext(null)
        if(patch.pinned===true)requestAnimationFrame(()=>contacts.current?.scrollTo({top:0,behavior:'instant'}))
      }
    })
  },[actions.conversations])

  const markChannelRead=async(id:string,sid?:string)=>{
    setContext(null)
    try{
      const result=await api.call<{acknowledged:boolean;reason?:string}>('channel.acknowledge',{id,all:true,...(sid?{sourceId:sid}:{})})
      if(!result.acknowledged)throw Error(uiText('Activate this window before marking messages as read.'))
      setError('')
      onRefresh?.()
    }catch(cause){
      setError((cause as Error).message)
    }
  }

  const catalog=useMemo<NewsEntry[]>(()=>{
    const socialRows:NewsEntry[]=social
      .filter(source=>!['youtube','x','telegram','zhihu','linkedin','reddit'].includes(source.platform)&&channels.some(channel=>channel.id===source.channelId))
      .map(source=>({
        kind:'source' as const,
        id:source.id,
        key:'source:'+source.id,
        channelId:source.channelId,
        platform:source.platform,
        enabled:source.enabled,
        source,
        at:source.lastPost?.publishedAt??source.createdAt,
        channel:{
          ...channels.find(channel=>channel.id===source.channelId)!,
          name:source.name,
          kind:source.platform,
          sourceCount:1,
          avatar:source.avatar,
          lastMessage:undefined,
          lastPost:source.lastPost,
          unreadCount:source.unreadCount,
          firstUnread:source.firstUnread,
        },
      }))
    const channelRows:NewsEntry[]=channels.map(channel=>({
      kind:'channel' as const,
      id:channel.id,
      key:conversationKey('channel',channel.id),
      platform:channel.kind,
      sourceCount:channel.sourceCount,
      at:Math.max(channel.lastPost?.publishedAt??0,channel.lastMessage?.createdAt??0,channel.createdAt),
      channel,
    }))
    return [...socialRows,...channelRows].sort(
      (a,b)=>Number(!!meta.state.conversations[b.key]?.pinned)-Number(!!meta.state.conversations[a.key]?.pinned)||b.at-a.at||a.id.localeCompare(b.id),
    )
  },[social,channels,meta.state.conversations])

  const archived=useMemo(()=>catalog.filter(entry=>meta.state.conversations[entry.key]?.archived),[catalog,meta.state.conversations])
  useEffect(()=>{if(scope==='archive'&&!archived.length)setScope('all')},[scope,archived.length])
  useEffect(()=>{if(scope==='archive'&&unreadOnly)setUnreadOnly(false)},[scope,unreadOnly])

  const unreadKeys=useMemo(()=>{
    const set=new Set<string>()
    for(const entry of catalog){
      const prefs=meta.state.conversations[entry.key]
      if(prefs?.archived)continue
      if(prefs?.unread||(entry.channel.unreadCount??0)>0)set.add(entry.key)
    }
    return set
  },[catalog,meta.state.conversations])

  const totalUnreadChannelPosts=useMemo(()=>channels.reduce((sum,c)=>sum+(c.unreadCount??0),0),[channels])

  const needle=query.trim().toLocaleLowerCase()
  const searchHaystackByKey=useMemo(()=>{
    const map=new Map<string,string>()
    for(const entry of catalog){
      const raw=[
        entry.channel.name,
        entry.channel.lastPost?.title,
        entry.channel.lastPost?.sourceName,
        entry.channel.lastMessage?.text,
        entry.channel.lastMessage?.authorName,
        ...(entry.kind==='source'?[entry.source.locator,entry.source.platform]:[]),
      ].filter(Boolean).join(' ')
      map.set(entry.key,raw.toLocaleLowerCase())
    }
    return map
  },[catalog])

  const orderingScope=`news:${scope}`
  const savedOrder=meta.state.orders?.[orderingScope]??[]
  const byKey=useMemo(()=>new Map(catalog.map(entry=>[entry.key,entry])),[catalog])
  const orderingKeys=useMemo(()=>pinnedFirst(
    orderedKeys(
      catalog
        .filter(entry=>scope==='archive'?meta.state.conversations[entry.key]?.archived:scope==='favorites'?!meta.state.conversations[entry.key]?.archived&&meta.state.conversations[entry.key]?.favorite:!meta.state.conversations[entry.key]?.archived)
        .map(entry=>entry.key),
      savedOrder,
    ),
    key=>!!meta.state.conversations[key]?.pinned,
  ),[catalog,scope,savedOrder,meta.state.conversations])

  const visibleEntries=useMemo(()=>orderingKeys.map(key=>byKey.get(key)!).filter(entry=>{
    if(!entry)return false
    if(unreadOnly&&scope!=='archive'&&!unreadKeys.has(entry.key))return false
    if(!needle)return true
    return Boolean(searchHaystackByKey.get(entry.key)?.includes(needle))
  }),[orderingKeys,byKey,unreadOnly,scope,unreadKeys,needle,searchHaystackByKey])

  const entryKeys=useMemo(()=>visibleEntries.map(entry=>entry.key),[visibleEntries])
  const sortIdentity=useMemo(()=>orderingScope+'\n'+needle+'\n'+(unreadOnly?'unread':'all')+'\n'+orderingKeys.filter(key=>preferences(key).pinned).join('\n'),[orderingScope,needle,unreadOnly,orderingKeys,meta.state.conversations])
  const sorting=useSortableList({
    keys:entryKeys,
    identity:sortIdentity,
    axis:'y',
    disabled:!active||!meta.ready||unreadOnly||!!context||!!listMenu||channelManager,
    animate:active&&meta.ready,
    label:key=>byKey.get(key)?.channel.name??key,
    save:order=>actions.reorder(orderingScope,pinnedFirst(mergeOrder(orderingKeys,order),key=>!!preferences(key).pinned),savedOrder),
  })
  const contacts=sorting.root
  const displayEntries=useMemo(()=>pinnedFirst(sorting.keys,key=>!!preferences(key).pinned).map(key=>byKey.get(key)!).filter(Boolean),[sorting.keys,meta.state.conversations,byKey])
  const virtualizeSidebar=displayEntries.length>SIDEBAR_VIRTUALIZE_THRESHOLD
  const focusedSidebarKeyRef=useRef<string|null>(null)
  const sidebarVirtual=useVirtualizer({
    count:displayEntries.length,
    getScrollElement:()=>contacts.current,
    estimateSize:()=>62,
    overscan:8,
    enabled:virtualizeSidebar,
    getItemKey:index=>displayEntries[index].key,
    rangeExtractor:range=>{
      const indices=new Set(defaultRangeExtractor(range))
      for(const pinnedKey of [activeKey,context?.key,focusedSidebarKeyRef.current]){
        if(!pinnedKey)continue
        const idx=displayEntries.findIndex(e=>e.key===pinnedKey)
        if(idx>=0)indices.add(idx)
      }
      return [...indices].sort((a,b)=>a-b)
    },
  })

  const rowHandlersRef=useRef({onChannel,conversations:actions.conversations})
  rowHandlersRef.current={onChannel,conversations:actions.conversations}
  const handleRowClick=useCallback((entry:NewsEntry,prefs:ConversationPreferences)=>{
    if(prefs.unread)void rowHandlersRef.current.conversations([entry.key],{unread:false})
    void rowHandlersRef.current.onChannel(entry.channel.id,entry.kind==='source'?entry.source.id:undefined)
  },[])
  const handleRowContext=useCallback((event:ReactMouseEvent<HTMLDivElement>,key:string)=>{
    event.preventDefault()
    setContext({...messageContextAnchor(event),key,owner:event.currentTarget})
  },[])
  const handleRowRestore=useCallback((key:string)=>{update([key],{archived:false})},[update])
  const handleRowMenu=useCallback((button:HTMLButtonElement,key:string)=>{
    const box=button.getBoundingClientRect()
    setContext({key,x:box.right+4,y:box.bottom+4,originX:box.right,originY:box.bottom,owner:button.closest<HTMLElement>('.message-contact-wrap')})
  },[])

  const openAllFeeds=useCallback(()=>{
    void onChannel(CONVERGED_CHANNEL_ID)
  },[onChannel])

  const displayEntriesRef=useRef(displayEntries);displayEntriesRef.current=displayEntries
  const conversationsPrefsRef=useRef(meta.state.conversations);conversationsPrefsRef.current=meta.state.conversations

  useEffect(()=>{
    if(!active)return
    const mod=clientModSymbol()
    return registerHubContextActions('news-shell',[
      {
        id:'news:all-feeds',
        title:isZh?'打开汇合流 · All Feeds':'Open All Feeds',
        icon:'radio-tower',
        badge:totalUnreadChannelPosts>0?compactUnreadLabel(totalUnreadChannelPosts):'News',
        keywords:'all feeds pulse news 汇合流 全部资讯',
        run:openAllFeeds,
      },
      {
        id:'news:toggle-unread',
        title:unreadOnly?(isZh?'显示全部频道':'Show all channels'):(isZh?'仅看未读频道':'Filter unread channels'),
        icon:'mail',
        badge:unreadKeys.size>0?compactUnreadLabel(unreadKeys.size):'News',
        keywords:'unread news filter 未读 筛选',
        run:()=>setUnreadOnly(v=>!v),
      },
      {
        id:'news:toggle-sidebar',
        title:sidebarCollapsed?(isZh?'展开 News 频道侧边栏':'Expand News sidebar'):(isZh?'收起 News 频道侧边栏':'Collapse News sidebar'),
        icon:sidebarCollapsed?'layout-sidebar-left':'layout-sidebar-left-off',
        shortcut:`${mod}\\`,
        badge:'News',
        keywords:'sidebar collapse zen wide 侧边栏 折叠 沉浸',
        run:()=>toggleSidebar(),
      },
      {
        id:'news:manage-subscriptions',
        title:isZh?'添加或管理频道订阅':'Add / Manage channels & sources',
        icon:'add',
        badge:'News',
        keywords:'channels rss telegram youtube x reddit zhihu 频道 订阅',
        run:()=>setChannelManager(true),
      },
    ])
  },[active,unreadOnly,sidebarCollapsed,unreadKeys.size,totalUnreadChannelPosts,isZh,toggleSidebar,openAllFeeds])

  useEffect(()=>{
    if(!active)return
    const onKeyDown=(event:KeyboardEvent)=>{
      if(event.defaultPrevented||isImeComposing(event))return
      if(isPrimaryModEvent(event)&&!event.shiftKey&&event.key==='\\'){
        if(hasVisibleModalDialog())return
        event.preventDefault()
        toggleSidebar()
        return
      }
      if(!event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return
      if(event.key!=='ArrowUp'&&event.key!=='ArrowDown')return
      const target=event.target instanceof HTMLElement?event.target:null
      if(!target||target.closest('[data-sort-start]')||target.closest('input, textarea, select, [contenteditable="true"], [aria-modal="true"], .messenger-menu')||hasVisibleModalDialog())return
      const list=displayEntriesRef.current
      if(!list.length)return
      const currentIndex=activeKey?list.findIndex(e=>e.key===activeKey):-1
      const nextIndex=event.key==='ArrowDown'?(currentIndex<0?0:Math.min(list.length-1,currentIndex+1)):(currentIndex<0?list.length-1:Math.max(0,currentIndex-1))
      const nextEntry=list[nextIndex]
      if(nextEntry&&nextEntry.key!==activeKey){
        event.preventDefault()
        handleRowClick(nextEntry,conversationsPrefsRef.current[nextEntry.key]??EMPTY_PREFS)
      }
    }
    window.addEventListener('keydown',onKeyDown)
    return()=>window.removeEventListener('keydown',onKeyDown)
  },[active,activeKey,handleRowClick,toggleSidebar])

  const renderChannelRow=(entry:NewsEntry,rowRef?:(node:Element|null)=>void,dataIndex?:number)=>(
    <NewsChannelRow
      key={entry.key}
      active={active}
      entry={entry}
      prefs={preferences(entry.key)}
      current={activeKey===entry.key}
      archiveScope={scope==='archive'}
      language={language}
      onRowClick={handleRowClick}
      onContext={handleRowContext}
      onRestore={handleRowRestore}
      onMenu={handleRowMenu}
      rowRef={rowRef}
      dataIndex={dataIndex}
    />
  )

  const showAllFeedsRow=scope==='all'&&(!needle||(isZh?'汇合流 all feeds 全部情报 资讯':'all feeds news pulse').includes(needle))
  const msgThemeDark=['black','space','midnight','sage'].includes(store.preferences?.viewAppearance?.news?.theme??store.preferences?.theme??'')
  const wp=store.preferences?.messageWallpaper
  const resetOrder=(key:string)=>{setListMenu(null);void actions.reorder(key,null,meta.state.orders?.[key]??[])}

  return <ChannelSocialContext.Provider value={socialContextValue}>
    <div className={`message-view news-view has-conversation${sidebarCollapsed?' is-sidebar-collapsed':''}`} hidden={!active} inert={!active} data-view-frozen={!active?'true':undefined} style={!active?{contain:'layout style paint'}:undefined}>
      <MessageWallpaper settings={wp} dark={msgThemeDark}/>
      <aside className="message-sidebar" aria-label={isZh?'资讯频道':'News channels'} onPointerDownCapture={event=>handleTelegramRipplePointerDown(event,'.message-contact, .message-archive-entry')} onClickCapture={event=>handleTelegramRippleClick(event,'.message-contact, .message-archive-entry')}>
        <header className="message-list-heading">
          <div className="message-heading-copy" style={{paddingLeft:4}}>
            <h1 title={isZh?`资讯频道 · ${channels.length}`:`News · ${channels.length}`}>
              <span className="message-heading-title">News</span>
              <span className="message-heading-count">{channels.length}</span>
            </h1>
          </div>
          <button type="button" onClick={()=>openHubQuickPeek({ref:{kind:'library',section:'saved-clips',title:isZh?'已收藏情报 · Saved Clips':'Saved Clips'}})} aria-label={uiText('Saved messages')} title={isZh?'已收藏情报 · Saved Clips':'Saved Clips (Library)'}><Icon name="bookmark"/></button>
          <button type="button" onClick={()=>setChannelManager(true)} aria-label={uiText('Manage channels and authors')} title={isZh?'添加 / 管理频道':'Add / Manage Channels'}><Icon name="add"/></button>
          <button type="button" className="message-directory-settings" aria-label={isZh?'资讯频道选项':'News list options'} title={isZh?'频道选项':'News options'} aria-expanded={!!listMenu} onClick={event=>{const box=event.currentTarget.getBoundingClientRect();setListMenu(listMenu?null:{x:box.right-240,y:box.bottom+6})}}><Icon name="settings-gear"/></button>
        </header>

        <label className="message-search">
          <Icon name="search"/>
          <input
            ref={search}
            aria-label={isZh?'搜索频道与订阅源':'Search channels'}
            placeholder={isZh?'搜索频道…':'Search channels…'}
            value={query}
            onChange={event=>setQuery(event.target.value)}
            onKeyDown={event=>{
              if(isImeComposing(event))return
              if(event.key==='Enter'&&query.trim()&&displayEntries.length){
                event.preventDefault()
                const firstEntry=displayEntries[0]
                handleRowClick(firstEntry,preferences(firstEntry.key))
              }else if(event.key==='Escape'){
                event.preventDefault()
                if(query)setQuery('')
                else if(unreadOnly)setUnreadOnly(false)
                else search.current?.blur()
              }
            }}
          />
          {query&&<button type="button" aria-label={uiText('Clear search')} onClick={event=>{event.preventDefault();setQuery('');search.current?.focus()}}><Icon name="close"/></button>}
          {scope!=='archive'&&(unreadKeys.size>0||unreadOnly)&&<button type="button" className="message-unread-filter" data-unread-filter="true" aria-pressed={unreadOnly} aria-label={isZh?'仅看未读频道':'Filter unread channels'} title={isZh?'仅看未读频道':'Filter unread channels'} onClick={event=>{event.preventDefault();event.stopPropagation();setUnreadOnly(v=>!v)}}><i className="message-unread-filter-dot" aria-hidden="true"/><span>{unreadKeys.size>0?compactUnreadLabel(unreadKeys.size):(isZh?'未读':'Unread')}</span></button>}
        </label>

        {scope==='archive'
          ?<div className="message-archive-heading"><button type="button" aria-label={uiText('Back to inbox')} onClick={()=>setScope('all')}><Icon name="arrow-left"/></button><span><strong>{isZh?'已归档频道':'Archived channels'}</strong><small>{isZh?'恢复频道至资讯列表':'Restore any channel to News'}</small></span><b>{archived.length}</b></div>
          :scope==='all'&&archived.length>0
            ?<button type="button" className="message-archive-entry" aria-label={isZh?'已归档频道':'Archived channels'} onClick={()=>setScope('archive')}><span className="message-archive-icon"><Icon name="archive"/></span><span><strong>{isZh?'已归档频道':'Archived channels'}</strong><small>{isZh?`${archived.length} 个已归档订阅`:`${archived.length} archived channels`}</small></span><b>{archived.length}</b><Icon name="chevron-right"/></button>
            :null}

        {(error||socialError||meta.error)&&<p className="message-list-error" role="alert">{error||socialError||meta.error}</p>}
        <span className="message-sort-status" role="status" aria-live="polite">{sorting.announcement}</span>

        <div ref={contacts} {...sorting.bindings} onFocusCapture={event=>{const k=(event.target as Element|null)?.closest<HTMLElement>('[data-conversation-key]')?.dataset.conversationKey;if(k)focusedSidebarKeyRef.current=k}} onBlurCapture={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node|null))focusedSidebarKeyRef.current=null}} className="message-contacts message-sortable" aria-label={isZh?'资讯频道列表':'News channels'} aria-busy={sorting.phase==='saving'} role="list">
          {showAllFeedsRow&&<div role="listitem" className="message-contact-wrap" data-conversation-key={CONVERGED_CONVERSATION_ID} data-selected={allFeedsActive?'true':undefined}>
            <button type="button" className={`message-contact${allFeedsActive?' selected':''}`} data-channel={CONVERGED_CHANNEL_ID} data-unread={totalUnreadChannelPosts>0||undefined} aria-current={allFeedsActive?'true':undefined} onClick={openAllFeeds}>
              <span className="message-contact-avatar" style={{display:'inline-flex',alignItems:'center',justifyContent:'center',width:40,height:40,borderRadius:12,background:'color-mix(in srgb, var(--accent, #3b82f6) 15%, transparent)',color:'var(--accent, #3b82f6)'}}><Icon name="radio-tower"/></span>
              <span className="message-contact-content">
                <span className="message-contact-line"><strong>{isZh?'汇合流 · All Feeds':'All Feeds'}</strong></span>
                <span className="message-contact-line message-contact-preview">
                  <span className="message-snippet">{isZh?`${channels.length} 个频道 · 今日脉搏与多源信号`:`${channels.length} channels · Today's Pulse`}</span>
                  {totalUnreadChannelPosts>0&&<i className="message-unread-dot message-unread-badge" data-unread-count={totalUnreadChannelPosts}>{compactUnreadLabel(totalUnreadChannelPosts)}</i>}
                </span>
              </span>
            </button>
          </div>}

          {!virtualizeSidebar?displayEntries.map(entry=>renderChannelRow(entry)):(()=>{
            const vRows=sidebarVirtual.getVirtualItems(),nodes:ReactNode[]=[];let end=0
            for(const vRow of vRows){
              const entry=displayEntries[vRow.index]
              if(!entry)continue
              const gap=Math.max(0,vRow.start-end);end=vRow.end
              if(gap>0)nodes.push(<div key={'gap-'+vRow.index} className="message-contacts-spacer" aria-hidden="true" style={{height:gap,flex:'none'}}/>)
              nodes.push(renderChannelRow(entry,sidebarVirtual.measureElement,vRow.index))
            }
            const tail=Math.max(0,sidebarVirtual.getTotalSize()-end)
            if(tail>0)nodes.push(<div key="gap-tail" className="message-contacts-spacer" aria-hidden="true" style={{height:tail,flex:'none'}}/>)
            return nodes
          })()}

          {!visibleEntries.length&&<div className="message-no-results hub-empty-state">
            <Icon name={unreadOnly?'pass':'radio-tower'}/>
            <strong>{unreadOnly?(isZh?'全部频道已读':'All channels caught up'):catalog.length?(isZh?'未找到匹配频道':'No channels found'):(isZh?'尚未订阅频道':'No channels subscribed yet')}</strong>
            <p>{unreadOnly?(isZh?'当前没有未读的频道更新。':'No unread channel updates remain.'):catalog.length?(isZh?'尝试其他关键词或查看全部频道。':'Try another keyword or clear search.'):(isZh?'订阅 X、Telegram、YouTube、Reddit、知乎等高信噪比信息源。':'Subscribe to X, Telegram, YouTube, Reddit, Zhihu and RSS feeds.')}</p>
            {unreadOnly?<button type="button" onClick={()=>setUnreadOnly(false)}>{isZh?'显示全部频道':'Show all channels'}</button>:catalog.length?<button type="button" onClick={()=>{setQuery('');setScope('all')}}>{isZh?'显示全部频道':'Show all channels'}</button>:<button type="button" onClick={()=>setChannelManager(true)}><Icon name="add"/> {isZh?'添加 / 管理频道':'Add / Manage Channels'}</button>}
          </div>}
        </div>
      </aside>

      {listMenu&&<MessageMenu className="message-list-menu" anchor={listMenu} label={isZh?'资讯频道选项':'News options'} onClose={()=>setListMenu(null)}>
        <button role="menuitem" onClick={()=>{setListMenu(null);setChannelManager(true)}}><Icon name="radio-tower"/>{uiText('Manage channels and authors')}</button>
        <button role="menuitem" onClick={()=>{setListMenu(null);toggleSidebar()}}><Icon name={sidebarCollapsed?'layout-sidebar-left':'layout-sidebar-left-off'}/>{sidebarCollapsed?(isZh?'展开侧边栏':'Expand sidebar'):(isZh?`收起侧边栏 (${clientModSymbol()}\\)`:`Collapse sidebar (${clientModSymbol()}\\)`)}</button>
        {scope!=='archive'&&<button role="menuitemcheckbox" aria-checked={unreadOnly} onClick={()=>{setListMenu(null);setUnreadOnly(v=>!v)}}><Icon name="mail"/>{isZh?'仅看未读频道':'Unread channels only'}</button>}
        <hr/>
        {scope!=='all'&&<button role="menuitem" onClick={()=>{setListMenu(null);setScope('all');void refreshSocial();onRefresh?.()}}><Icon name="arrow-left"/>{uiText('Back to inbox')}</button>}
        <button role="menuitem" onClick={()=>{setListMenu(null);setScope('favorites')}}><Icon name="star"/>{uiText('Favorites')}</button>
        {scope==='all'&&archived.length>0&&<button role="menuitem" onClick={()=>{setListMenu(null);setScope('archive')}}><Icon name="archive"/>{uiText('Archived')}</button>}
        {savedOrder.length>0&&<button role="menuitem" onClick={()=>resetOrder(orderingScope)}><Icon name="history"/>{uiText('Restore recent conversation order')}</button>}
      </MessageMenu>}

      {context&&<MessageMenu anchor={context} owner={context.owner} label={isZh?'频道操作':'Channel actions'} onClose={()=>setContext(null)}>
        <span className="messenger-menu-label">{isZh?'频道':'CHANNEL'}</span>
        <button role="menuitem" onClick={()=>update([context.key],{pinned:!preferences(context.key).pinned})}><Icon name="pinned"/>{preferences(context.key).pinned?uiText('Unpin conversation'):uiText('Pin conversation')}</button>
        <button role="menuitem" onClick={()=>update([context.key],{favorite:!preferences(context.key).favorite})}><Icon name="star"/>{preferences(context.key).favorite?uiText('Remove from favorites'):uiText('Add to favorites')}</button>
        {(context.key.startsWith('channel:')&&channels.some(channel=>context.key==='channel:'+channel.id&&channel.unreadCount>0)||social.some(source=>context.key===source.key&&source.unreadCount>0))&&<button role="menuitem" onClick={()=>void markChannelRead(social.find(source=>source.key===context.key)?.channelId??context.key.slice(8),social.find(source=>source.key===context.key)?.id)}><Icon name="check-all"/>{uiText('Mark as read')}</button>}
        <button role="menuitem" onClick={()=>update([context.key],{unread:!preferences(context.key).unread})}><Icon name="mail"/>{preferences(context.key).unread?uiText('Clear unread reminder'):uiText('Mark as unread')}</button>
        {!context.key.startsWith('source:')&&<button role="menuitem" onClick={()=>{void openHubEntity({kind:'library',section:'search'});setContext(null)}}><Icon name="search"/>{uiText('Search conversation history')}</button>}
        <hr/>
        <button role="menuitem" onClick={()=>update([context.key],{archived:!preferences(context.key).archived})}><Icon name="archive"/>{preferences(context.key).archived?uiText('Move to inbox'):uiText('Archive conversation')}</button>
      </MessageMenu>}

      {active&&channelManager&&<Suspense fallback={null}><ChannelSourcesDialog onClose={()=>{setChannelManager(false);onRefresh?.()}}/></Suspense>}

      <div ref={stageRef} className="message-stage">
        {sidebarCollapsed&&<button type="button" className="message-sidebar-expand" data-sidebar-expand="true" aria-label={isZh?'展开资讯侧边栏':'Expand News sidebar'} title={`${isZh?'展开侧边栏':'Expand sidebar'} (${clientModSymbol()}\\)`} onClick={()=>toggleSidebar(false)}><Icon name="layout-sidebar-left"/>{unreadKeys.size>0&&<span className="message-sidebar-expand-badge">{compactUnreadLabel(unreadKeys.size)}</span>}</button>}
        {allFeedsActive
          ?<AllFeedsView channels={channels} store={store} onBack={openAllFeeds} onOpenChannel={(id,sid)=>void onChannel(id,sid)}/>
          :children}
      </div>
    </div>
  </ChannelSocialContext.Provider>
},(prev,next)=>{
  if(prev.active===false&&next.active===false)return true
  return (
    prev.active===next.active&&
    prev.language===next.language&&
    prev.actions===next.actions&&
    prev.meta===next.meta&&
    prev.store===next.store&&
    prev.channels===next.channels&&
    prev.channelId===next.channelId&&
    prev.sourceId===next.sourceId&&
    prev.onChannel===next.onChannel&&
    prev.onRefresh===next.onRefresh&&
    prev.children===next.children
  )
})

export const NewsView=memo(function NewsView(props:Props){
  const {language}=useI18n()
  const actions=useMessengerActions()!,meta=useMessengerMeta()!
  return <NewsViewInner {...props} language={language} actions={actions} meta={meta}/>
})
