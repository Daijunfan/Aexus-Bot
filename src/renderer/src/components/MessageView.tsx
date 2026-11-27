import {ChannelAvatar,ChannelSocialContext,channelPlatform} from './ChannelAvatar'
import '../styles/message-send.css'
import '../styles/messages.css'
import {GroupAvatar} from './GroupAvatar'
import {NativeBotDirectoryContext,NativeBotManageContext,NativeBotRows,nativeBotKey,useNativeBotDirectory} from './BotDirectory'
import type {NativeBotSummary} from '../../../shared/bot-management'
import {botIssueLabel} from './BotIssueNotice'
export {GroupAvatar} from './GroupAvatar'
import {MissionStatus,QuestionPendingCountBadge,CollaborationHealth,useCollaborationStatus} from './ChatQuestions'
import {formatMessageClock,formatMessageDateTime,formatShortMonthDay} from '../message-time'
import {UserMessageAvatar} from './MessageIdentity'
import {conversationCategories,isBuiltinMessageCategory,inCategory,uniqueConversations,type SocialElement} from '../../../shared/message-categories'
import {useCatalog} from './useCatalog'
import {affectsInbox} from '../../../shared/store-changes'
import {useSortableList} from '../chat/useSortableList'
import {handleTelegramRippleClick,handleTelegramRipplePointerDown} from '../chat/telegramRipple'
import {playMessageMotion} from '../chat/surfaceMotion'
import {mergeOrder,orderedKeys,pinnedFirst} from '../../../shared/messenger-order'
import {MessageWallpaper} from '../chat/MessageWallpaper'
import {translate as uiText,useI18n} from '../i18n'
import {useDraftText,useMessengerActions,useMessengerDirectory,useMessengerMeta,useMessengerUI,type MessengerActions,type MessengerMeta,type MessengerUI} from './useMessenger'
import {MessageMenu,messageContextAnchor} from './MessageMenu'
import {hasVisibleModalDialog} from './TeamViews'
import {conversationKey,plainMessagePreview,type ConversationFolder,type ConversationPreferences} from '../../../shared/messenger'
import {EmployeePortrait} from './EmployeePortrait'
import {MessageListAvatar,useMessageAvatarMotion,type MessageAvatarState} from './MessageListAvatar'
import {CanvasMotion} from '../office/motion'
import {lazy,memo,Suspense,useCallback,useContext,useEffect,useMemo,useRef,useState,type MouseEvent as ReactMouseEvent,type ReactNode} from 'react'
import {defaultRangeExtractor,useVirtualizer} from '@tanstack/react-virtual'
import type {Store,StoredSession,Session} from '../../../shared/types'
import type {InboxEntry} from '../../../shared/messages'
import {employeeReady} from '../../../shared/types'
import {engineDefinition} from '../../../shared/engines'
import {rolePolicy} from '../../../shared/roles'
import {api} from '../api'
import {Icon} from './Icon'
import {ConversationFolders} from './ConversationFolders'
import {CONVERGED_CHANNEL_ID,CONVERGED_CONVERSATION_ID,type ChannelView} from '../../../shared/channels'
import type {ChatGroupView} from '../../../shared/chat-groups'
import {botConversationSubtitle} from './BotAvatar'
import {openHubQuickPeek,registerHubContextActions,recordHubHistoryLocation} from '../navigation/hubActivityStore'
import {openHubEntity} from '../navigation/hubRouter'
import {clientModSymbol,isClientMac,isImeComposing,isPrimaryModEvent} from '../utils/clientPlatform'
import {AllFeedsView} from './AllFeedsView'

const ConversationFolderEditor=lazy(()=>import('./CategoryEditor').then(m=>({default:m.ConversationFolderEditor})))
const MessageProfileEditor=lazy(()=>import('./MessageProfileEditor').then(m=>({default:m.MessageProfileEditor})))

const EmployeeProfile=lazy(()=>import('./EmployeeProfile').then(m=>({default:m.EmployeeProfile})))
const ForwardMessageDialog=lazy(()=>import('./ForwardMessageDialog').then(m=>({default:m.ForwardMessageDialog})))
const GroupEditor=lazy(()=>import('./GroupEditor').then(m=>({default:m.GroupEditor})))
const ChannelSourcesDialog=lazy(()=>import('./ChannelSourcesDialog').then(m=>({default:m.ChannelSourcesDialog})))
const BotWorkers=lazy(()=>import('./BotNativeManager').then(m=>({default:m.NativeBotManager})))
const BotConnectionDialog=lazy(()=>import('./BotWorkerParts').then(m=>({default:m.BotConnectionDialog})))
const EmployeeDeleteDialog=lazy(()=>import('./EmployeeDeleteDialog').then(m=>({default:m.EmployeeDeleteDialog})))
const MessageEmployeesDialog=lazy(()=>import('./MessageEmployeesDialog').then(m=>({default:m.MessageEmployeesDialog})))
const ClearPrivateHistoryDialog=lazy(()=>import('./PrivateConversationFiles').then(m=>({default:m.ClearPrivateHistoryDialog})))

const BOTS_SIDEBAR_COLLAPSED_KEY='aexus.bots.sidebarCollapsed'

export const MessageAvatar=memo(function MessageAvatar({employee,large=false}:{employee:StoredSession;large?:boolean}){
  
return <EmployeePortrait employeeId={employee.id} avatar={employee.avatar??(employee.engine==='codex'?'robot':'cat')} color={employee.color} large={large}/>})
export function messageStatus(card:StoredSession,session?:Session){
  if(!employeeReady(card))return card.initialization?.status==='failed'?'Initialization failed':'Getting ready…'
  if(session?.approvals?.length)return 'Needs your approval'
  if(session?.acknowledging)return 'Confirming message…'
  if(session?.busy)return session.activityPreview?.kind==='speech'?'Responding…':'Working…'
  if(card.workspaceError||session?.error)return 'Needs attention'
  return 'Ready'
}
const dateLabel=(value:number|null)=>{if(!value)return '';const date=new Date(value);return date.toDateString()===new Date().toDateString()?formatMessageClock(value):formatShortMonthDay(date)}
const compactUnreadLabel=(count:number)=>count>=1000?`${(count/1000).toFixed(count>=10000?0:1).replace(/\.0$/,'')}K`:String(count)
type CatalogEntry=
  |{kind:'source';id:string;key:string;channelId:string;platform:string;enabled:boolean;source:SocialElement;at:number;channel:ChannelView}
  |{kind:'channel';id:string;key:string;platform:ChannelView['kind'];sourceCount:number;at:number;channel:ChannelView}
  |{kind:'group';id:string;key:string;botKind:ChatGroupView['bot'] extends {kind:infer K}?K|undefined:string|undefined;at:number;group:ChatGroupView}
  |{kind:'employee';id:string;key:string;at:number;card:StoredSession}

type ContactRowProps={
  active:boolean
  entry:CatalogEntry
  store:Store
  session?:Session
  preview?:InboxEntry
  prefs:ConversationPreferences
  current:boolean
  draft?:string
  pendingCount:number
  activeGroupMembers?:StoredSession[]
  authorNames:Map<string,string>
  loading:boolean
  selecting:boolean
  checked:boolean
  archiveScope:boolean
  language:string
  onRowClick:(entry:CatalogEntry,prefs:ConversationPreferences)=>void
  onContext:(event:ReactMouseEvent<HTMLDivElement>,key:string)=>void
  onRestore:(key:string)=>void
  onMenu:(button:HTMLButtonElement,key:string)=>void
  rowRef?:(node:Element|null)=>void
  dataIndex?:number
}

const MessageContactRow=memo(function MessageContactRow({
  active,entry,store,session,preview,prefs,current,draft:propDraft,pendingCount,activeGroupMembers,authorNames,loading,selecting,checked,archiveScope,onRowClick,onContext,onRestore,onMenu,rowRef,dataIndex,
}:ContactRowProps){
  const liveDraft=useDraftText(entry.key,active)
  const rawDraft=(propDraft?.trim()?propDraft:undefined)??liveDraft
  const draft=rawDraft?.trim()?rawDraft:undefined
  const source=entry.kind==='source'?entry.source:undefined
  const channel=(entry.kind==='channel'||entry.kind==='source')?entry.channel:undefined
  const group=entry.kind==='group'?entry.group:undefined
  const card=entry.kind==='employee'?entry.card:undefined
  const timestamp=channel?Math.max(channel.lastPost?.publishedAt??0,channel.lastMessage?.createdAt??0)||null:group?.lastMessage?.createdAt??preview?.updatedAt??null
  const title=channel?.name??group?.name??card!.title
  const unreadCount=channel?.unreadCount??0
  const unread=!!prefs.unread||(channel?unreadCount>0:group?group.unread:!!preview?.unread)
  const state:MessageAvatarState=card&&(!employeeReady(card)||session?.approvals?.length||session?.error||card.workspaceError)?'attention':session?.busy?(session.activityPreview?.kind==='speech'?'responding':'working'):'idle'
  const status=card?uiText(messageStatus(card,session)):''
  const thinkingList=activeGroupMembers??[]
  const snippet=draft?<><em>{uiText('Draft:')} </em>{plainMessagePreview(draft)}</>:channel?(channel.lastMessage&&channel.lastMessage.createdAt>=(channel.lastPost?.publishedAt??0)?<><b className="message-snippet-author">{channel.lastMessage.author?.kind==='operator'?uiText('You'):channel.lastMessage.authorName}: </b>{plainMessagePreview(channel.lastMessage.text)}</>:channel.lastPost?<>{channel.lastPost.sourceName&&channel.lastPost.sourceName!==channel.name&&<b className="message-snippet-author">{channel.lastPost.sourceName}: </b>}{plainMessagePreview(channel.lastPost.title)||uiText('New article')}</>:(source?<>{channelPlatform(source.platform)} · {source.locator}</>:<>{uiText(channel.kind==='reddit'?'{0} sources':channel.sourceCount===1?'{0} author':'{0} authors',[channel.sourceCount])}{channel.postCount>0?` · ${uiText(channel.postCount===1?'{0} post':'{0} posts',[channel.postCount])}`:''}</>)):card&&(state!=='idle')?<>{session?.busy&&state!=='attention'&&<span className="message-typing" aria-hidden="true"><i/><i/><i/></span>}{status}</>:group?.bot?.issue?<span className="message-bot-issue"><Icon name="warning"/>{botIssueLabel(group.bot.issue)}</span>:thinkingList.length>0?<><span className="message-typing" aria-hidden="true"><i/><i/><i/></span>{thinkingList.length===1?uiText('{0} is thinking',[thinkingList[0].title]):uiText('{0} thinking',[thinkingList.length])}</>:group?(group.lastMessage?<><b className="message-snippet-author">{group.lastMessage.author?.kind==='operator'?uiText('You'):group.lastMessage.authorName}: </b>{group.lastMessage.removed?uiText('Message withdrawn'):plainMessagePreview(group.lastMessage.text)}</>:group.bot?uiText(botConversationSubtitle(group.bot!)):`${group.members.length} ${uiText('members')}`):preview?.error??(preview?.text?<>{preview.role==='user'&&<b className="message-snippet-author">{preview.author?.kind==='operator'?uiText('You'):preview.author?.kind==='agent'?(authorNames.get(preview.author.employeeId)??uiText('Former teammate')):uiText('Message')}: </b>}{plainMessagePreview(preview.text)}</>:loading?uiText('Loading history…'):`${uiText(rolePolicy(card!.managementRole).label)} · ${engineDefinition(card!.engine).label}`)
  const roleTag=card&&card.managementRole!=='employee'?uiText(rolePolicy(card.managementRole).label):undefined
  const rowHint=channel?(source?`${channelPlatform(source.platform)} · ${source.locator}`:`${uiText('Channel')} · ${uiText(channel.kind==='reddit'?'{0} sources':channel.sourceCount===1?'{0} author':'{0} authors',[channel.sourceCount])}`):group?(group.bot?uiText(botConversationSubtitle(group.bot)):`${uiText('Group ·')} ${group.members.length} ${uiText('members')}`):`${uiText(rolePolicy(card!.managementRole).label)} · ${engineDefinition(card!.engine).label}`
  const canMenu=!selecting
  return <div ref={rowRef} data-index={dataIndex} role="listitem" className="message-contact-wrap" data-sort-key={entry.key} data-conversation-key={entry.key} data-selected={current?'true':undefined} data-has-menu={canMenu?'true':undefined} onContextMenu={event=>onContext(event,entry.key)}>
    <button data-sort-start aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" aria-description={uiText('Drag to reorder. On touch screens, hold before dragging.')} title={rowHint} className={`message-contact ${group?'message-group-contact ':''}${current?'selected':''}`} data-channel={source?undefined:channel?.id} data-parent-channel={source?channel?.id:undefined} data-source={source?.id} data-chat={group?.id} data-employee={card?.id} data-unread={unread||undefined} data-draft={draft?'true':undefined} aria-label={uiText(channel?'Open channel {0}':group&&!group.bot?'Open group {0}':'Message {0}',[title])} aria-current={current?'true':undefined} onClick={()=>onRowClick(entry,prefs)}>
      {selecting&&<span className={`message-selection-box ${checked?'checked':''}`}><Icon name={checked?'check':'circle-outline'}/></span>}
      {channel?<ChannelAvatar kind={channel.kind} avatar={channel.avatar} name={channel.name} social={!!source}/>:group?<GroupAvatar group={group} store={store}/>:<span className="message-contact-avatar"><MessageListAvatar avatar={card!.avatar??(card!.engine==='codex'?'robot':'cat')} color={card!.color} state={state} continuous/><i data-state={state==='idle'?'ready':state} title={status}/></span>}
      <span className="message-contact-content"><span className="message-contact-line"><strong>{title}</strong>{roleTag&&<span className="message-role-pill">{roleTag}</span>}{prefs.pinned&&<Icon name="pinned"/>}<time dateTime={timestamp?new Date(timestamp).toISOString():undefined} title={timestamp?formatMessageDateTime(timestamp,true):undefined}>{dateLabel(timestamp)}</time></span><span className="message-contact-line message-contact-preview"><span className={`message-snippet ${state==='working'||state==='responding'||thinkingList.length>0?'working':''} ${draft?'draft':''}`}>{snippet}</span><QuestionPendingCountBadge count={pendingCount}/>{unread&&<i className="message-unread-dot message-unread-badge" data-unread-count={channel&&unreadCount>0?unreadCount:undefined} aria-label={channel&&unreadCount>0?uiText(unreadCount===1?'{0} unread update':'{0} unread updates',[unreadCount]):uiText(channel?'Unread reminder':group?'Unread group messages':'Unread reply')}>{channel&&unreadCount>0?compactUnreadLabel(unreadCount):uiText('Unread')}</i>}</span></span>
    </button>
    {archiveScope&&!selecting&&<button className="message-restore-conversation" aria-label={uiText("Restore {0}",[title])} title={uiText("Move to inbox")} onClick={()=>onRestore(entry.key)}><Icon name="discard"/><span>{uiText('Restore')}</span></button>}
    {!selecting&&<button className="message-row-menu" aria-label={uiText('Actions for {0}',[title])} onClick={event=>onMenu(event.currentTarget,entry.key)}><Icon name="ellipsis"/></button>}
  </div>
},(prev,next)=>{
  if(!prev.active&&!next.active)return true
  if(prev.active!==next.active||prev.current!==next.current||prev.prefs!==next.prefs||prev.draft!==next.draft||prev.pendingCount!==next.pendingCount||prev.selecting!==next.selecting||prev.checked!==next.checked||prev.archiveScope!==next.archiveScope||prev.loading!==next.loading||prev.language!==next.language||prev.dataIndex!==next.dataIndex||prev.rowRef!==next.rowRef||prev.authorNames!==next.authorNames)return false
  if(prev.entry.kind!==next.entry.kind||prev.entry.key!==next.entry.key||prev.entry.at!==next.entry.at)return false
  if(prev.entry.kind==='employee'&&next.entry.kind==='employee')return prev.entry.card===next.entry.card&&prev.session===next.session&&prev.preview===next.preview
  if(prev.entry.kind==='group'&&next.entry.kind==='group'){
    const prevMembers=prev.activeGroupMembers,nextMembers=next.activeGroupMembers
    const sameMembers=prevMembers===nextMembers||(!!prevMembers&&!!nextMembers&&prevMembers.length===nextMembers.length&&prevMembers.every((m,i)=>m===nextMembers[i]))
    return prev.entry.group===next.entry.group&&sameMembers&&prev.store.avatarCatalog===next.store.avatarCatalog
  }
  if(prev.entry.kind==='channel'&&next.entry.kind==='channel')return prev.entry.channel===next.entry.channel
  if(prev.entry.kind==='source'&&next.entry.kind==='source')return prev.entry.source===next.entry.source&&prev.entry.channel.unreadCount===next.entry.channel.unreadCount&&prev.entry.channel.lastPost===next.entry.channel.lastPost
  return false
})

const EMPTY_PREFS:ConversationPreferences={}
const EMPTY_NATIVE_BOTS:NativeBotSummary[]=[]
const SIDEBAR_VIRTUALIZE_THRESHOLD=24
type Props={active?:boolean;store:Store;sessions:Session[];selectedId?:string;groupId?:string;groups:ChatGroupView[];channels?:ChannelView[];channelId?:string;sourceId?:string;onChannel?:(id:string,sourceId?:string)=>void|Promise<unknown>;onGroup:(id:string)=>void|Promise<unknown>;drafts:Record<string,string>;onOpen:(card:StoredSession)=>void|Promise<unknown>;onNew:()=>void;groupError?:string;onRefresh?:()=>void;children?:ReactNode}
type InnerProps=Props&{language:string;actions:MessengerActions;meta:MessengerMeta;ui:MessengerUI;pendingQuestions:Record<string,number>}

const MessageViewInner=memo(function MessageViewInner({active=true,language,actions,meta,ui,pendingQuestions,store,sessions,selectedId,groupId,groups,onGroup,channels=[],channelId,sourceId,onChannel,drafts,onOpen,onNew,groupError,onRefresh,children}:InnerProps){
  const isZh=language==='zh-CN'
  const stageRef=useRef<HTMLDivElement>(null)
  const [sidebarCollapsed,setSidebarCollapsed]=useState<boolean>(()=>{try{return typeof localStorage!=='undefined'&&localStorage.getItem(BOTS_SIDEBAR_COLLAPSED_KEY)==='1'}catch{return false}})
  const [sidebarSegment,setSidebarSegment]=useState<'all'|'feeds'|'bots'|'unread'>('all')
  const [convergedOpen,setConvergedOpen]=useState<boolean>(channelId===CONVERGED_CHANNEL_ID)
  const unreadOnly=sidebarSegment==='unread'
  const setUnreadOnly=useCallback((next:boolean|((prev:boolean)=>boolean))=>{
   setSidebarSegment(prev=>{
    const curr=prev==='unread'
    const resolved=typeof next==='function'?next(curr):next
    return resolved?'unread':'all'
   })
  },[])
  useEffect(()=>{
   if(channelId===CONVERGED_CHANNEL_ID){
    setConvergedOpen(true)
   }else if(channelId||groupId||selectedId){
    setConvergedOpen(false)
   }
  },[channelId,groupId,selectedId])
  const toggleSidebar=useCallback((force?:boolean)=>{
   setSidebarCollapsed(prev=>{
    const next=typeof force==='boolean'?force:!prev
    if(next===prev)return prev
    try{localStorage.setItem(BOTS_SIDEBAR_COLLAPSED_KEY,next?'1':'0')}catch{}
    const stage=stageRef.current
    if(stage){
     playMessageMotion(stage,[{opacity:.94,transform:next?'translate3d(-6px,0,0)':'translate3d(6px,0,0)'},{opacity:1,transform:'translate3d(0,0,0)'}],140)
    }
    return next
   })
  },[])

  const native=useNativeBotDirectory(active),nativeRequests=useRef(new Map<string,Promise<{id:string}>>()),nativeEpoch=useRef(0)
  const nativeBotItems=useMemo(()=>native.catalog?.items??EMPTY_NATIVE_BOTS,[native.catalog?.items])
  const [nativeOpening,setNativeOpening]=useState<string|null>(null),[nativeTarget,setNativeTarget]=useState<Pick<NativeBotSummary,'provider'|'nativeId'>|undefined>()
  useEffect(()=>()=>{nativeEpoch.current++},[])
  const prevActiveRef=useRef(active)
  useEffect(()=>{
   const wasActive=prevActiveRef.current
   prevActiveRef.current=active
   if(!active){
    void actions.flushDrafts().catch(()=>{})
    if(wasActive){
     if(ui.library)actions.setLibrary(null)
     if(ui.forward)actions.setForward(null)
     if(ui.replyTarget)actions.setReplyTarget(null)
     setListMenu(null);setContext(null);setProfileOpen(false);setFolderEditor(null);setChannelManager(false);setNewGroup(false);setEmployeesOpen(false);setDeleteEmployee(null);setClearPrivateCard(null);setEditingGroup(null);setBotAction(null);setBotsOpen(false)
    }
   }
  },[active,actions,ui.library,ui.forward,ui.replyTarget])
  const {value:social,ready:socialReady,error:socialError,refresh:refreshSocial}=useCatalog<SocialElement>('messenger.social',true,event=>event.channel==='channel:changed',80,{includeDisabled:true},active)
  const socialContextValue=useMemo(()=>({value:social,ready:socialReady}),[social,socialReady])
  const {directory,updateDirectory:patchDirectory}=useMessengerDirectory()
  const {scope,categoryId,query}=directory
  const committedKey=convergedOpen?CONVERGED_CONVERSATION_ID:channelId?(sourceId?'source:'+sourceId:conversationKey('channel',channelId)):groupId?conversationKey('group',groupId):selectedId?conversationKey('employee',selectedId):undefined
  const activeKey=committedKey
  const [folderEditor,setFolderEditor]=useState<ConversationFolder|'new'|null>(null),[listMenu,setListMenu]=useState<{x:number;y:number}|null>(null),[selecting,setSelecting]=useState(false),[selected,setSelected]=useState<string[]>([]),[context,setContext]=useState<ReturnType<typeof messageContextAnchor>&{key:string;owner:HTMLElement|null}|null>(null)
  const preferences=(key:string)=>meta.state.conversations[key]??EMPTY_PREFS
  const toggle=useCallback((key:string)=>setSelected(previous=>previous.includes(key)?previous.filter(id=>id!==key):[...previous,key]),[])
  const update=useCallback((keys:string[],patch:ConversationPreferences)=>{void actions.conversations(keys,patch).then(ok=>{if(ok){setContext(null);setSelected([]);setSelecting(false);if(patch.pinned===true)requestAnimationFrame(()=>contacts.current?.scrollTo({top:0,behavior:'instant'}))}})},[actions.conversations])
  const [newGroup,setNewGroup]=useState(false),[channelManager,setChannelManager]=useState(false),[profileOpen,setProfileOpen]=useState(false),[botsOpen,setBotsOpen]=useState(false)
  const [employeesOpen,setEmployeesOpen]=useState(false),[deleteEmployee,setDeleteEmployee]=useState<StoredSession|null>(null),[clearPrivateCard,setClearPrivateCard]=useState<StoredSession|null>(null),[editingGroup,setEditingGroup]=useState<ChatGroupView|null>(null),[botAction,setBotAction]=useState<{bot:ChatGroupView;mode:'edit'|'remove'}|null>(null)
  const [error,setError]=useState('')
  const {value:inbox,loading,error:loadError,refresh:refreshInbox}=useCatalog<InboxEntry>('session.inbox',true,event=>event.channel==='store:changed'?affectsInbox(event.payload):['direct:changed','session:user','session:turn-start','session:turn-end','session:closed','session:error'].includes(event.channel),80,{},active)
  const markChannelRead=async(id:string,sourceId?:string)=>{setContext(null);try{const result=await api.call<{acknowledged:boolean;reason?:string}>('channel.acknowledge',{id,all:true,...(sourceId?{sourceId}:{})});if(!result.acknowledged)throw Error(uiText('Activate this window before marking messages as read.'));setError('')}catch(cause){setError((cause as Error).message)}}
  const search=useRef<HTMLInputElement>(null)
  const authorNamesRef=useRef(new Map<string,string>())
  const authorNames=useMemo(()=>{
    const prev=authorNamesRef.current
    if(prev.size===store.sessions.length&&store.sessions.every(card=>prev.get(card.id)===card.title))return prev
    const next=new Map(store.sessions.map(card=>[card.id,card.title]))
    authorNamesRef.current=next
    return next
  },[store.sessions])
  const live=useMemo(()=>new Map(sessions.map(session=>[session.cardId??session.id,session])),[sessions])
  const groupThinking=useMemo(()=>{
    const map=new Map<string,StoredSession[]>()
    for(const session of sessions){
      if(!(session.busy||session.acknowledging)||session.approvals?.length)continue
      const chat=session.currentTask?.chat
      if(!chat||!('groupId' in chat))continue
      const card=store.sessions.find(item=>item.id===(session.cardId??session.id)&&!item.deleting)
      if(!card)continue
      const list=map.get(chat.groupId)??[]
      if(!list.some(item=>item.id===card.id))list.push(card)
      map.set(chat.groupId,list)
    }
    return map
  },[sessions,store.sessions])
  const previews=useMemo(()=>new Map(inbox.map(entry=>[entry.employeeId,entry])),[inbox])
  const cards=useMemo(()=>store.sessions.filter(card=>!card.deleting).sort((a,b)=>(previews.get(b.id)?.updatedAt??b.createdAt)-(previews.get(a.id)?.updatedAt??a.createdAt)||a.id.localeCompare(b.id)),[store.sessions,previews])
  const folders=useMemo(()=>meta.state.categories??conversationCategories(meta.state.folders),[meta.state.categories,meta.state.folders]),activeFolder=scope==='all'?folders.find(folder=>folder.id===categoryId):undefined,editableFolder=activeFolder&&!isBuiltinMessageCategory(activeFolder.id)?activeFolder:undefined,allInbox=scope==='all'&&!activeFolder,archiveAvailable=!activeFolder,needle=query.trim().toLocaleLowerCase()
  useEffect(()=>{if(meta.ready&&categoryId&&!folders.some(folder=>folder.id===categoryId))patchDirectory({categoryId:undefined,scope:'all'})},[meta.ready,categoryId,folders])
  useEffect(()=>{if(scope==='archive'&&unreadOnly)setUnreadOnly(false)},[scope,unreadOnly])
  const catalog=useMemo(()=>[...social.filter(source=>!['youtube','x','telegram','zhihu','linkedin','reddit'].includes(source.platform)&&channels.some(channel=>channel.id===source.channelId)).map(source=>({kind:'source' as const,id:source.id,channelId:source.channelId,platform:source.platform,enabled:source.enabled,source,at:source.lastPost?.publishedAt??source.createdAt,channel:{...channels.find(channel=>channel.id===source.channelId)!,name:source.name,kind:source.platform,sourceCount:1,avatar:source.avatar,lastMessage:undefined,lastPost:source.lastPost,unreadCount:source.unreadCount,firstUnread:source.firstUnread}})),...channels.map(channel=>({kind:'channel' as const,id:channel.id,platform:channel.kind,sourceCount:channel.sourceCount,at:Math.max(channel.lastPost?.publishedAt??0,channel.lastMessage?.createdAt??0,channel.createdAt),channel})),...groups.map(group=>({kind:'group' as const,id:group.id,botKind:group.bot?.kind,at:group.lastMessage?.createdAt??group.createdAt,group})),...cards.map(card=>({kind:'employee' as const,id:card.id,at:previews.get(card.id)?.updatedAt??card.createdAt,card}))].map(entry=>({...entry,key:entry.kind==='source'?'source:'+entry.id:conversationKey(entry.kind,entry.id)})).sort((a,b)=>Number(!!meta.state.conversations[b.key]?.pinned)-Number(!!meta.state.conversations[a.key]?.pinned)||b.at-a.at||a.id.localeCompare(b.id)),[social,channels,groups,cards,previews,meta.state.conversations])
  const archived=useMemo(()=>catalog.filter(entry=>meta.state.conversations[entry.key]?.archived),[catalog,meta.state.conversations])
  useEffect(()=>{if(meta.ready&&!loading&&scope==='archive'&&!archived.length)patchDirectory({scope:'all'})},[scope,archived.length])
  const categoryUnread=useMemo(()=>{
    const unreadKeys=new Set<string>()
    for(const entry of catalog){
      const prefs=meta.state.conversations[entry.key]
      if(prefs?.archived)continue
      const isUnread=!!prefs?.unread||(entry.kind==='channel'||entry.kind==='source'?(entry.channel.unreadCount??0)>0:entry.kind==='group'?!!entry.group.unread:!!previews.get(entry.card.id)?.unread)
      if(isUnread)unreadKeys.add(entry.key)
    }
    const counts:Record<string,number>={}
    for(const folder of folders){
      let total=0
      for(const entry of catalog){
        if(unreadKeys.has(entry.key)&&inCategory(folder,entry))total++
      }
      counts[folder.id]=total
    }
    return {all:unreadKeys.size,counts,unreadKeys}
  },[catalog,folders,previews,meta.state.conversations])
  // Pre-indexed lowercase search haystacks (< 0.05ms per keystroke)
  const searchHaystackByKey=useMemo(()=>{
    const map=new Map<string,string>()
    for(const entry of catalog){
      const raw=(entry.kind==='channel'||entry.kind==='source')
        ?[entry.channel.name,entry.channel.lastPost?.title,entry.channel.lastPost?.sourceName,entry.channel.lastMessage?.text,entry.channel.lastMessage?.authorName,...(entry.kind==='source'?[entry.source.locator,entry.source.platform]:[])].filter(Boolean).join(' ')
        :entry.kind==='group'
          ?[entry.group.name,...entry.group.members.map(member=>member.title)].filter(Boolean).join(' ')
          :[entry.card.title,entry.card.role,entry.card.engine,entry.card.cwd,previews.get(entry.card.id)?.text].filter(Boolean).join(' ')
      map.set(entry.key,raw.toLocaleLowerCase())
    }
    return map
  },[catalog,previews])
  const orderingScope=activeFolder?.id??scope,savedOrder=meta.state.orders?.[orderingScope]??[],byKey=useMemo(()=>new Map(catalog.map(entry=>[entry.key,entry])),[catalog])
  const orderingKeys=useMemo(()=>pinnedFirst(orderedKeys(catalog.filter(entry=>(scope==='archive'?meta.state.conversations[entry.key]?.archived:scope==='favorites'?!meta.state.conversations[entry.key]?.archived&&meta.state.conversations[entry.key]?.favorite:activeFolder?true:!meta.state.conversations[entry.key]?.archived)&&(!activeFolder||inCategory(activeFolder,entry))).map(entry=>entry.key),savedOrder),key=>!!meta.state.conversations[key]?.pinned),[catalog,scope,activeFolder,savedOrder,meta.state.conversations])
  const scopeKeys=orderingKeys
  const conversations=useMemo(()=>uniqueConversations(scopeKeys.map(key=>byKey.get(key)!).filter(entry=>{
    if(!entry)return false
    if(sidebarSegment==='feeds'&&entry.kind!=='channel'&&entry.kind!=='source')return false
    if(sidebarSegment==='bots'&&entry.kind!=='employee'&&entry.kind!=='group')return false
    if(unreadOnly&&scope!=='archive'&&!categoryUnread.unreadKeys.has(entry.key))return false
    if(!needle)return true
    return Boolean(searchHaystackByKey.get(entry.key)?.includes(needle))
  })),[scopeKeys,byKey,sidebarSegment,unreadOnly,scope,categoryUnread.unreadKeys,needle,searchHaystackByKey])
  const nativeCandidates=useMemo(()=>scope==='all'?(native.catalog?.items??[]).filter(item=>!groups.some(group=>group.bot?.provider===item.provider&&(group.bot.nativeId===item.nativeId||group.bot.remoteId===item.messagingId))&&(!activeFolder||inCategory(activeFolder,{key:'native:'+nativeBotKey(item),kind:'group',botKind:item.kind}))):[],[scope,native.catalog,groups,activeFolder])
  const nativeHaystackByKey=useMemo(()=>new Map(nativeCandidates.map(item=>[nativeBotKey(item),[item.name,item.localName,item.descriptionPreview,item.provider].filter(Boolean).join(' ').toLocaleLowerCase()])),[nativeCandidates])
  const nativeAvailable=useMemo(()=>unreadOnly?[]:(needle?nativeCandidates.filter(item=>nativeHaystackByKey.get(nativeBotKey(item))?.includes(needle)):nativeCandidates),[nativeCandidates,nativeHaystackByKey,needle,unreadOnly]),nativeScope=scope==='all'&&(!activeFolder||['outsource','private'].includes(activeFolder.include??''))
  const headingCount=useMemo(()=>uniqueConversations(scopeKeys.map(key=>byKey.get(key)!)).length+nativeCandidates.length,[scopeKeys,byKey,nativeCandidates])
  const nativeSummary=native.catalog&&!native.catalog.providers.some(provider=>provider.available||provider.stale)?uiText('Connect native bots'):native.catalog?uiText(native.catalog.totals.complete?'{0} bots · {1} groups':'Available: {0} bots · {1} groups',[native.catalog.totals.bots,native.catalog.totals.groups]):uiText('Loading native directory…')
  const manageNative=useCallback((item?:Pick<NativeBotSummary,'provider'|'nativeId'>)=>{nativeEpoch.current++;setNativeTarget(item);setBotsOpen(true)},[])
  const openNative=async(item:NativeBotSummary)=>{
   const key=nativeBotKey(item),epoch=++nativeEpoch.current;setNativeOpening(key);setError('')
   let request=nativeRequests.current.get(key)
   if(!request){request=api.call<{id:string}>('bot.connect',{provider:item.provider,nativeId:item.nativeId});nativeRequests.current.set(key,request)}
   try{const group=await request;onRefresh?.();void native.refresh();if(epoch===nativeEpoch.current)onGroup(group.id)}
   catch(cause){if(epoch===nativeEpoch.current)setError((cause as Error).message)}
   finally{if(nativeRequests.current.get(key)===request)nativeRequests.current.delete(key);setNativeOpening(value=>value===key?null:value)}
  }
  const chooseCategory=useCallback((id?:string)=>{nativeEpoch.current++;patchDirectory({categoryId:id,scope:'all',query:''});setContext(null);setListMenu(null);setSelecting(false);setSelected([])},[patchDirectory])
  const chooseAllCategory=useCallback(()=>chooseCategory(),[chooseCategory])
  const openCreateCategory=useCallback(()=>setFolderEditor('new'),[])
  const chooseScope=(value:'all'|'favorites'|'archive')=>{nativeEpoch.current++;patchDirectory({query:'',scope:value,categoryId:undefined});if(value==='archive')setUnreadOnly(false);setListMenu(null);setSelecting(false);setSelected([]);if(value==='all'){void refreshInbox();void refreshSocial();onRefresh?.()}}
  const conversationKeys=useMemo(()=>conversations.map(entry=>entry.key),[conversations])
  const sortIdentity=useMemo(()=>orderingScope+'\n'+(categoryId??'')+'\n'+needle+'\n'+(unreadOnly?'unread':'all')+'\n'+orderingKeys.filter(key=>preferences(key).pinned).join('\n'),[orderingScope,categoryId,needle,unreadOnly,orderingKeys,meta.state.conversations])
  const sorting=useSortableList({keys:conversationKeys,identity:sortIdentity,axis:'y',disabled:!active||!meta.ready||selecting||unreadOnly||!!context||!!listMenu||!!folderEditor||newGroup||channelManager,animate:active&&meta.ready,label:key=>{const entry=byKey.get(key);return entry?.kind==='channel'||entry?.kind==='source'?entry.channel.name:entry?.kind==='group'?entry.group.name:entry?.card.title??key},save:order=>actions.reorder(orderingScope,pinnedFirst(mergeOrder(orderingKeys,order),key=>!!preferences(key).pinned),savedOrder)}),contacts=sorting.root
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
  const resetOrder=(key:string)=>{setListMenu(null);void actions.reorder(key,null,meta.state.orders?.[key]??[])}
  const animatedAvatars=useMessageAvatarMotion(active)
  const contextEntry=context?byKey.get(context.key):undefined
  const editEmployee=(card:StoredSession)=>void api.call('view.open',{kind:'employee',employee:card.id})
  const selectingRef=useRef(selecting);selectingRef.current=selecting
  const rowHandlersRef=useRef({onChannel,onGroup,onOpen,conversations:actions.conversations})
  rowHandlersRef.current={onChannel,onGroup,onOpen,conversations:actions.conversations}
  const handleRowClick=useCallback((entry:CatalogEntry,prefs:ConversationPreferences)=>{
    nativeEpoch.current++
    if(selectingRef.current){toggle(entry.key);return}
    setConvergedOpen(false)
    if(prefs.unread)void rowHandlersRef.current.conversations([entry.key],{unread:false})
    if(entry.kind==='channel'||entry.kind==='source'){void rowHandlersRef.current.onChannel?.(entry.channel.id,entry.kind==='source'?entry.source.id:undefined)}
    else if(entry.kind==='group'){void rowHandlersRef.current.onGroup(entry.group.id)}
    else{void rowHandlersRef.current.onOpen(entry.card)}
  },[toggle])
  const displayEntriesRef=useRef(displayEntries);displayEntriesRef.current=displayEntries
  const conversationsPrefsRef=useRef(meta.state.conversations);conversationsPrefsRef.current=meta.state.conversations

  // Record fine-grained conversation history for non-channel chats (ChannelConversation records its own)
  useEffect(()=>{
   if(!active||channelId)return
   if(selectedId){
    const card=store.sessions.find(c=>c.id===selectedId)
    recordHubHistoryLocation({kind:'chat',conversation:`employee:${selectedId}`,title:card?.title})
   }else if(groupId){
    const grp=groups.find(g=>g.id===groupId)
    recordHubHistoryLocation({kind:'chat',conversation:`group:${groupId}`,title:grp?.name})
   }
  },[active,channelId,selectedId,groupId,store.sessions,groups])

  // Dynamic Cmd+K context actions for Bots view
  useEffect(()=>{
   if(!active)return
   const mod=clientModSymbol()
   return registerHubContextActions('bots-shell',[
    {
     id:'bots:toggle-unread',
     title:unreadOnly?(isZh?'显示全部会话（退出仅看未读）':'Show all conversations'):(isZh?'仅看未读会话与资讯':'Filter unread conversations & feeds'),
     icon:'mail',
     badge:categoryUnread.all>0?compactUnreadLabel(categoryUnread.all):'Bots',
     keywords:'unread inbox filter 未读 筛选',
     run:()=>setUnreadOnly(v=>!v),
    },
    {
     id:'bots:toggle-sidebar',
     title:sidebarCollapsed?(isZh?'展开 Bots 会话侧边栏':'Expand Bots sidebar'):(isZh?'收起 Bots 会话侧边栏（沉浸宽屏）':'Collapse Bots sidebar'),
     icon:sidebarCollapsed?'layout-sidebar-left':'layout-sidebar-left-off',
     shortcut:`${mod}\\`,
     badge:'Bots',
     keywords:'sidebar collapse zen wide 侧边栏 折叠 沉浸',
     run:()=>toggleSidebar(),
    },
    {
     id:'bots:saved-messages',
     title:isZh?'打开已收藏消息与情报':'Open saved messages & articles',
     icon:'bookmark',
     badge:'Library',
     keywords:'saved bookmarks clips 收藏 书签',
     run:()=>openHubQuickPeek({ref:{kind:'library',section:'saved-clips',title:isZh?'已收藏情报 · Saved Clips':'Saved Clips'}}),
    },
    {
     id:'bots:manage-subscriptions',
     title:isZh?'管理频道与信息源订阅':'Manage channels & subscriptions',
     icon:'radio-tower',
     badge:'Bots',
     keywords:'channels rss telegram youtube x reddit zhihu 频道 订阅',
     run:()=>setChannelManager(true),
    },
   ])
  },[active,unreadOnly,sidebarCollapsed,categoryUnread.all,isZh,toggleSidebar,actions])

  // Cmd+\ sidebar toggle & Alt+ArrowUp/Down conversation stepping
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
    if(selectingRef.current)return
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
  const handleRowContext=useCallback((event:ReactMouseEvent<HTMLDivElement>,key:string)=>{
    event.preventDefault()
    setContext({...messageContextAnchor(event),key,owner:event.currentTarget})
  },[])
  const handleRowRestore=useCallback((key:string)=>{update([key],{archived:false})},[update])
  const handleRowMenu=useCallback((button:HTMLButtonElement,key:string)=>{
    const box=button.getBoundingClientRect()
    setContext({key,x:box.right+4,y:box.bottom+4,originX:box.right,originY:box.bottom,owner:button.closest<HTMLElement>('.message-contact-wrap')})
  },[])
  const renderContactRow=(entry:CatalogEntry,rowRef?:(node:Element|null)=>void,dataIndex?:number)=>{
   const card=entry.kind==='employee'?entry.card:undefined
   const group=entry.kind==='group'?entry.group:undefined
   const rawDraft=card?drafts[card.id]:undefined
   const draft=rawDraft?.trim()?rawDraft:undefined
   return <MessageContactRow
    key={entry.key}
    active={active}
    entry={entry}
    store={store}
    session={card?live.get(card.id):undefined}
    preview={card?previews.get(card.id):undefined}
    prefs={preferences(entry.key)}
    current={activeKey===entry.key}
    draft={draft}
    pendingCount={pendingQuestions[entry.key]??0}
    activeGroupMembers={group&&!group.bot?groupThinking.get(group.id):undefined}
    authorNames={authorNames}
    loading={loading}
    selecting={selecting}
    checked={selectedSet.has(entry.key)}
    archiveScope={scope==='archive'}
    language={language}
    onRowClick={handleRowClick}
    onContext={handleRowContext}
    onRestore={handleRowRestore}
    onMenu={handleRowMenu}
    rowRef={rowRef}
    dataIndex={dataIndex}
   />
  }
  const selectedSet=useMemo(()=>new Set(selected),[selected])
  const topUnreadChannel=useMemo(()=>channels.filter(c=>c.unreadCount>0).sort((a,b)=>b.unreadCount-a.unreadCount)[0],[channels])
  const totalUnreadChannelPosts=useMemo(()=>channels.reduce((sum,c)=>sum+(c.unreadCount??0),0),[channels])
  const readyBotCount=useMemo(()=>cards.filter(card=>employeeReady(card)).length,[cards])
  const hasConversation=Boolean(convergedOpen||selectedId||groupId||channelId)
  const showConvergedEntry=scope==='all'&&(sidebarSegment==='feeds'||sidebarSegment==='all'||(sidebarSegment==='unread'&&totalUnreadChannelPosts>0))&&(!needle||(isZh?'汇合流 all feeds 全部情报':'all feeds converged').includes(needle))
  const openConvergedFeeds=useCallback(()=>{
   setConvergedOpen(true)
   void onChannel?.(CONVERGED_CHANNEL_ID)
  },[onChannel])
  const msgThemeDark=['black','space','midnight','sage'].includes(store.preferences?.viewAppearance?.messages?.theme??store.preferences?.theme??'')
  const wp=store.preferences?.messageWallpaper
  const customWpDark=(()=>{if(wp?.palette!=='custom'||!wp.colors?.length)return msgThemeDark;const lums=wp.colors.map(hex=>{const m=/^#?([0-9a-f]{6})$/i.exec(hex.trim());if(!m)return 0.5;const v=parseInt(m[1],16);return(0.299*((v>>16)&255)+0.587*((v>>8)&255)+0.114*(v&255))/255});return lums.reduce((a,b)=>a+b,0)/lums.length<0.48})()
  return <ChannelSocialContext.Provider value={socialContextValue}><NativeBotManageContext.Provider value={manageNative}><NativeBotDirectoryContext.Provider value={nativeBotItems}><CanvasMotion.Provider value={active&&animatedAvatars}><div className={`message-view${hasConversation?' has-conversation':''}${sidebarCollapsed?' is-sidebar-collapsed':''}`} hidden={!active} inert={!active} data-view-frozen={!active?'true':undefined} style={!active?{contain:'layout style paint'}:undefined} data-wallpaper-tone={wp?.palette==='custom'?(customWpDark?'dark':'light'):undefined}>
    <MessageWallpaper settings={wp} dark={msgThemeDark}/>
    <aside className="message-sidebar" aria-label={uiText("Conversations")} onPointerDownCapture={event=>handleTelegramRipplePointerDown(event,'.message-contact, .message-archive-entry')} onClickCapture={event=>handleTelegramRippleClick(event,'.message-contact, .message-archive-entry')}>
      <header className="message-list-heading"><button className="message-profile-open" aria-label={uiText('Your message profile')} title={uiText('Your message profile')} onClick={()=>setProfileOpen(true)}><UserMessageAvatar profile={meta.state.profile}/></button><div className="message-heading-copy"><h1 title={uiText('Conversations')+' · '+headingCount}><span className="message-heading-title">Bots</span><span className="message-heading-count">{headingCount}</span></h1></div><button onClick={()=>openHubQuickPeek({ref:{kind:'library',section:'saved-clips',title:isZh?'已收藏情报 · Saved Clips':'Saved Clips'}})} aria-label={uiText("Saved messages")} title={isZh?'已收藏情报 · Saved Clips':'Saved Clips (Library)'}><Icon name="bookmark"/></button><button aria-label={uiText('Manage native bots and groups')} title={nativeSummary} onClick={()=>manageNative()}><Icon name="robot"/></button><button className="message-directory-settings" aria-label={uiText("Conversation list options")} title={uiText("Bots settings and options")} aria-expanded={!!listMenu} onClick={event=>{const box=event.currentTarget.getBoundingClientRect();setListMenu(listMenu?null:{x:box.right-260,y:box.bottom+6})}}><Icon name="settings-gear"/></button></header>
      {/* 3-Segment Top Switcher: [汇合流 Feeds] · [智能体 Bots & Groups] · [未读 Unread] (+ All toggle) */}
      <nav className="message-segment-switcher" role="tablist" aria-label={isZh?'会话视图切换':'Bots sidebar segments'} style={{display:'flex',alignItems:'center',gap:4,padding:'0 12px 8px'}}>
        {([
          {id:'feeds' as const,label:isZh?'汇合流':'Feeds'},
          {id:'bots' as const,label:isZh?'智能体':'Bots & Groups'},
          {id:'unread' as const,label:isZh?'未读':'Unread',badge:categoryUnread.all},
        ]).map(seg=>{
          const activeSeg=sidebarSegment===seg.id
          return <button key={seg.id} type="button" role="tab" aria-selected={activeSeg} data-sidebar-segment={seg.id} onClick={()=>setSidebarSegment(activeSeg?'all':seg.id)} style={{flex:1,display:'inline-flex',alignItems:'center',justifyContent:'center',gap:4,padding:'5px 6px',borderRadius:8,border:activeSeg?'1px solid color-mix(in srgb, var(--accent, #3b82f6) 45%, transparent)':'1px solid transparent',background:activeSeg?'color-mix(in srgb, var(--accent, #3b82f6) 13%, transparent)':'color-mix(in srgb, var(--surface-subtle, rgba(148,163,184,0.1)) 100%, transparent)',color:activeSeg?'var(--accent, #3b82f6)':'inherit',fontSize:11.5,fontWeight:activeSeg?600:500,cursor:'pointer',whiteSpace:'nowrap'}}>
            <span>{seg.label}</span>
            {seg.badge? <b style={{fontSize:10.5,opacity:0.85}}>{compactUnreadLabel(seg.badge)}</b>:null}
          </button>
        })}
        {sidebarSegment!=='all'&&<button type="button" data-sidebar-segment="all" title={isZh?'显示全部':'Show All'} onClick={()=>setSidebarSegment('all')} style={{padding:'5px 7px',borderRadius:8,border:'1px solid transparent',background:'transparent',color:'inherit',opacity:0.7,fontSize:11,cursor:'pointer'}}>{isZh?'全':'All'}</button>}
      </nav>
      <label className="message-search"><Icon name="search"/><input ref={search} aria-label={uiText("Search conversations")} placeholder={uiText("Search conversations…")} value={query} onChange={event=>patchDirectory({query:event.target.value})} onKeyDown={event=>{if(isImeComposing(event))return;if(event.key==='ArrowDown'){if(!displayEntries.length)return;event.preventDefault();if(virtualizeSidebar){const targetKey=displayEntries[0].key;focusedSidebarKeyRef.current=targetKey;sidebarVirtual.scrollToIndex(0,{align:'auto'});requestAnimationFrame(()=>{const btn=contacts.current?.querySelector<HTMLButtonElement>(`[data-conversation-key="${CSS.escape(targetKey)}"] .message-contact`);btn?.focus({preventScroll:true})})}else{const first=contacts.current?.querySelector<HTMLButtonElement>('.message-contact:not(:disabled)');if(first){first.focus();first.scrollIntoView({block:'nearest'})}}}else if(event.key==='Enter'&&query.trim()){if(displayEntries.length){event.preventDefault();const firstEntry=displayEntries[0];handleRowClick(firstEntry,preferences(firstEntry.key))}}else if(event.key==='Escape'){event.preventDefault();if(query){patchDirectory({query:''})}else if(unreadOnly){setUnreadOnly(false)}else{search.current?.blur()}}}}/>{query&&<button type="button" aria-label={uiText("Clear search")} onClick={event=>{event.preventDefault();patchDirectory({query:''});search.current?.focus()}}><Icon name="close"/></button>}{scope!=='archive'&&(categoryUnread.all>0||unreadOnly)&&<button type="button" className="message-unread-filter" data-unread-filter="true" aria-pressed={unreadOnly} aria-label={isZh?'仅看未读会话':'Filter unread conversations'} title={isZh?'仅看未读会话':'Filter unread conversations'} onClick={event=>{event.preventDefault();event.stopPropagation();setUnreadOnly(v=>!v)}}><i className="message-unread-filter-dot" aria-hidden="true"/><span>{categoryUnread.all>0?compactUnreadLabel(categoryUnread.all):(isZh?'未读':'Unread')}</span></button>}</label>
      <ConversationFolders folders={folders} selectedId={activeFolder?.id} allSelected={!activeFolder} allUnread={categoryUnread.all} unreadCounts={categoryUnread.counts} onSelect={chooseCategory} onAll={chooseAllCategory} onCreate={openCreateCategory} onEdit={setFolderEditor}/>
      {nativeScope&&activeFolder?.include==='outsource'&&<div className="message-native-summary" data-native-complete={native.catalog?.totals.complete}><button aria-label={uiText('Manage native bots and groups')} onClick={()=>manageNative()}><Icon name="robot"/><span>{nativeSummary}</span></button><button aria-label={uiText('Refresh native directory')} title={uiText('Refresh native directory')} disabled={native.loading} onClick={()=>void native.refresh()}><Icon name="refresh"/></button></div>}
      {nativeScope&&native.error&&<p className="message-list-error" role="alert">{native.error}</p>}
      {query&&<button className="message-search-history" onClick={()=>void openHubEntity({kind:'library',section:'search',query})}><Icon name="search"/><span>{uiText("Search all messages for “")}{query}”</span><Icon name="arrow-right"/></button>}
      {scope==='archive'?<div className="message-archive-heading"><button aria-label={uiText("Back to inbox")} onClick={()=>chooseScope('all')}><Icon name="arrow-left"/></button><span><strong>{uiText("Archived chats")}</strong><small>{uiText("Restore any conversation to your inbox")}</small></span><b>{archived.length}</b></div>:allInbox&&archived.length>0?<button className="message-archive-entry" aria-label={uiText("Archived chats")} onClick={()=>chooseScope('archive')}><span className="message-archive-icon"><Icon name="archive"/></span><span><strong>{uiText("Archived chats")}</strong><small>{uiText("Private chats, groups and channels")}</small></span><b>{archived.length}</b><Icon name="chevron-right"/></button>:null}

      {(error||groupError||loadError||socialError||meta.error)&&<p className="message-list-error" role="alert">{error||groupError||loadError||socialError||meta.error}</p>}
      {selecting&&<div className="message-bulk-actions" role="toolbar" aria-label={uiText("Selected conversation actions")}><span>{uiText('{0} selected',[selected.length])}</span><button disabled={!selected.length} onClick={()=>update(selected,{pinned:true})} aria-label={uiText("Pin selected conversations")}><Icon name="pinned"/></button>{archiveAvailable&&<button disabled={!selected.length} onClick={()=>update(selected,{archived:scope!=='archive'})} aria-label={scope==='archive'?uiText("Restore selected conversations"):uiText("Archive selected conversations")}><Icon name="archive"/></button>}<button disabled={!selected.length} onClick={()=>update(selected,{unread:true})} aria-label={uiText("Mark selected conversations unread")}><Icon name="mail"/></button><button onClick={()=>{setSelecting(false);setSelected([])}} aria-label={uiText("Cancel conversation selection")}><Icon name="close"/></button></div>}
      <span className="message-sort-status" role="status" aria-live="polite">{sorting.announcement}</span>
      <CanvasMotion.Provider value={active&&animatedAvatars}><div ref={contacts} {...sorting.bindings} onFocusCapture={event=>{const k=(event.target as Element|null)?.closest<HTMLElement>('[data-conversation-key]')?.dataset.conversationKey;if(k)focusedSidebarKeyRef.current=k}} onBlurCapture={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node|null))focusedSidebarKeyRef.current=null}} onKeyDown={event=>{if(event.defaultPrevented||isImeComposing(event)||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;const currentButton=(event.target as HTMLElement|null)?.closest<HTMLButtonElement>('.message-contact');if(!currentButton||!contacts.current?.contains(currentButton))return;const currentKey=currentButton.closest<HTMLElement>('[data-conversation-key]')?.dataset.conversationKey;const idx=currentKey?displayEntries.findIndex(e=>e.key===currentKey):-1;if(idx<0)return;event.preventDefault();if(event.key==='ArrowUp'&&idx===0){search.current?.focus();return}const nextIdx=event.key==='Home'?0:event.key==='End'?displayEntries.length-1:event.key==='ArrowDown'?Math.min(displayEntries.length-1,idx+1):Math.max(0,idx-1);const targetEntry=displayEntries[nextIdx];if(!targetEntry)return;focusedSidebarKeyRef.current=targetEntry.key;if(virtualizeSidebar){sidebarVirtual.scrollToIndex(nextIdx,{align:'auto'});requestAnimationFrame(()=>{const btn=contacts.current?.querySelector<HTMLButtonElement>(`[data-conversation-key="${CSS.escape(targetEntry.key)}"] .message-contact`);btn?.focus({preventScroll:true})})}else{const targetRow=contacts.current?.querySelector<HTMLButtonElement>(`[data-conversation-key="${CSS.escape(targetEntry.key)}"] .message-contact`);if(targetRow){targetRow.focus();targetRow.scrollIntoView({block:'nearest'})}}}} className="message-contacts message-sortable" data-selecting={selecting?'true':undefined} aria-label={uiText("Conversations")} aria-busy={sorting.phase==='saving'} role="list">
        {showConvergedEntry&&<div role="listitem" className="message-contact-wrap" data-conversation-key={CONVERGED_CONVERSATION_ID} data-selected={convergedOpen?'true':undefined}>
          <button type="button" className={`message-contact${convergedOpen?' selected':''}`} data-channel={CONVERGED_CHANNEL_ID} data-unread={totalUnreadChannelPosts>0||undefined} aria-current={convergedOpen?'true':undefined} onClick={openConvergedFeeds}>
            <span className="message-contact-avatar" style={{display:'inline-flex',alignItems:'center',justifyContent:'center',width:40,height:40,borderRadius:12,background:'color-mix(in srgb, var(--accent, #3b82f6) 15%, transparent)',color:'var(--accent, #3b82f6)'}}><Icon name="radio-tower"/></span>
            <span className="message-contact-content"><span className="message-contact-line"><strong>{isZh?'汇合流 · All Feeds':'All Feeds'}</strong></span><span className="message-contact-line message-contact-preview"><span className="message-snippet">{isZh?`${channels.length} 个频道 · 今日脉搏与多源信号`:`${channels.length} channels · Today's Pulse`}</span>{totalUnreadChannelPosts>0&&<i className="message-unread-dot message-unread-badge" data-unread-count={totalUnreadChannelPosts}>{compactUnreadLabel(totalUnreadChannelPosts)}</i>}</span></span>
          </button>
        </div>}
        {!virtualizeSidebar?displayEntries.map(entry=>renderContactRow(entry)):(()=>{
         const vRows=sidebarVirtual.getVirtualItems(),nodes:ReactNode[]=[];let end=0
         for(const vRow of vRows){
          const entry=displayEntries[vRow.index]
          if(!entry)continue
          const gap=Math.max(0,vRow.start-end);end=vRow.end
          if(gap>0)nodes.push(<div key={'gap-'+vRow.index} className="message-contacts-spacer" aria-hidden="true" style={{height:gap,flex:'none'}}/>)
          nodes.push(renderContactRow(entry,sidebarVirtual.measureElement,vRow.index))
         }
         const tail=Math.max(0,sidebarVirtual.getTotalSize()-end)
         if(tail>0)nodes.push(<div key="gap-tail" className="message-contacts-spacer" aria-hidden="true" style={{height:tail,flex:'none'}}/>)
         return nodes
        })()}
        {nativeAvailable.length>0&&<NativeBotRows items={nativeAvailable} directory={nativeBotItems} opening={nativeOpening} disabled={selecting} onOpen={item=>void openNative(item)} onManage={manageNative}/>}
        {!conversations.length&&!nativeAvailable.length&&!native.loading&&<div className="message-no-results hub-empty-state"><Icon name={unreadOnly?'pass':activeFolder?'folder':'search'}/><strong>{unreadOnly?(isZh?'全部未读消息已清零':'All unread updates triaged'):activeFolder&&!needle?uiText('No conversations in this category'):catalog.length?uiText("No conversations found"):uiText("Your team starts here")}</strong><p>{unreadOnly?(isZh?'当前筛选下没有待处理的未读会话或频道更新。':'No unread conversations or channel updates remain in this view.'):editableFolder&&!needle?uiText('Choose any conversations to keep together.'):activeFolder&&!needle?uiText('New matching conversations are included automatically.'):catalog.length?uiText("Try another name or select All."):uiText("Add an employee to start a direct conversation.")}</p>{unreadOnly?<button onClick={()=>setUnreadOnly(false)}>{isZh?'显示全部会话':'Show all conversations'}</button>:editableFolder&&!needle?<button onClick={()=>setFolderEditor(editableFolder)}>{uiText('Add conversations')}</button>:catalog.length?<button onClick={()=>{chooseCategory()}}>{uiText('All conversations')}</button>:<button onClick={onNew}>{uiText("Add Employee")}</button>}</div>}
      </div></CanvasMotion.Provider>
    </aside>
    {listMenu&&<MessageMenu className="message-list-menu" anchor={listMenu} label={uiText('Conversation list options')} onClose={()=>setListMenu(null)}><button role="menuitem" onClick={()=>{setListMenu(null);void api.call('view.open',{kind:'settings'}).catch(cause=>setError(cause.message))}}><Icon name="settings-gear"/>{uiText('Bots settings')}</button><button role="menuitem" onClick={()=>{setListMenu(null);toggleSidebar()}}><Icon name={sidebarCollapsed?'layout-sidebar-left':'layout-sidebar-left-off'}/>{sidebarCollapsed?(isZh?'展开侧边栏':'Expand sidebar'):(isZh?`收起侧边栏 (${clientModSymbol()}\\) `:`Collapse sidebar (${clientModSymbol()}\\)`)}</button>{scope!=='archive'&&<button role="menuitemcheckbox" aria-checked={unreadOnly} onClick={()=>{setListMenu(null);setUnreadOnly(v=>!v)}}><Icon name="mail"/>{isZh?'仅看未读会话':'Unread conversations only'}</button>}<hr/>{(scope!=='all'||!!activeFolder)&&<button role="menuitem" onClick={()=>chooseScope('all')}><Icon name="arrow-left"/>{uiText('Back to inbox')}</button>}<button role="menuitem" onClick={()=>chooseScope('favorites')}><Icon name="star"/>{uiText('Favorites')}</button>{allInbox&&archived.length>0&&<button role="menuitem" onClick={()=>chooseScope('archive')}><Icon name="archive"/>{uiText('Archived')}</button>}{savedOrder.length>0&&<button role="menuitem" onClick={()=>resetOrder(orderingScope)}><Icon name="history"/>{uiText('Restore recent conversation order')}</button>}{!!meta.state.orders?.categories?.length&&<button role="menuitem" onClick={()=>resetOrder('categories')}><Icon name="list-ordered"/>{uiText('Restore category order')}</button>}<hr/><button role="menuitem" onClick={()=>{setListMenu(null);onNew()}}><Icon name="add"/>{uiText('Add Employee')}</button><button role="menuitem" onClick={()=>{setListMenu(null);setEmployeesOpen(true)}}><Icon name="person"/>{uiText('Manage employees')}</button><button role="menuitem" onClick={()=>{setListMenu(null);setNewGroup(true)}}><Icon name="organization"/>{uiText('New group')}</button><button role="menuitem" onClick={()=>{setListMenu(null);setSelecting(!selecting);setSelected([])}}><Icon name="checklist"/>{uiText('Select conversations')}</button><button role="menuitem" onClick={()=>{setListMenu(null);setChannelManager(true)}}><Icon name="radio-tower"/>{uiText('Manage channels and authors')}</button><button role="menuitem" onClick={()=>{setListMenu(null);setFolderEditor('new')}}><Icon name="add"/>{uiText('Create category')}</button>{editableFolder&&<button role="menuitem" onClick={()=>{setListMenu(null);setFolderEditor(editableFolder)}}><Icon name="edit"/>{uiText('Edit category')}</button>}</MessageMenu>}
    {profileOpen&&<Suspense fallback={null}><MessageProfileEditor onClose={()=>setProfileOpen(false)}/></Suspense>}
    {folderEditor&&<Suspense fallback={null}><ConversationFolderEditor folder={folderEditor==='new'?undefined:folderEditor} conversations={catalog.map(entry=>(entry.kind==='channel'||entry.kind==='source')?{key:entry.key,title:entry.channel.name,kind:entry.kind,platform:entry.platform,enabled:entry.kind==='source'?entry.enabled:undefined,description:entry.kind==='source'?entry.platform+' · '+entry.source.locator:uiText('Channel'),avatar:<ChannelAvatar kind={entry.channel.kind} avatar={entry.channel.avatar} name={entry.channel.name} social={entry.kind==='source'}/>,archived:preferences(entry.key).archived}:entry.kind==='group'?{key:entry.key,title:entry.group.name,kind:entry.kind,botKind:entry.group.bot?.kind,description:entry.group.bot?uiText(botConversationSubtitle(entry.group.bot!)):uiText('Group ·')+' '+entry.group.members.length+' '+uiText('members'),avatar:<GroupAvatar group={entry.group} store={store}/>,archived:preferences(entry.key).archived}:{key:entry.key,title:entry.card.title,kind:entry.kind,description:uiText(rolePolicy(entry.card.managementRole).label)+' · '+engineDefinition(entry.card.engine).label,avatar:<MessageAvatar employee={entry.card}/>,archived:preferences(entry.key).archived})} onClose={()=>setFolderEditor(null)} onSaved={id=>{const creating=folderEditor==='new';setFolderEditor(null);if(creating)chooseCategory(id)}}/></Suspense>}
    {context&&<MessageMenu anchor={context} owner={context.owner} label={uiText("Conversation actions")} onClose={()=>setContext(null)}>
      <span className="messenger-menu-label">{uiText("CONVERSATION")}</span>
      {contextEntry?.kind==='employee'&&<><button role="menuitem" onClick={()=>{const id=contextEntry.card.id;setContext(null);void api.call('view.open',{kind:'conversation',employee:id})}}><Icon name="agent-conversation"/>{uiText('Agent conversation')}</button><button role="menuitem" onClick={()=>{openHubQuickPeek({ref:{kind:'library',section:'files',title:contextEntry.card.title}});setContext(null)}}><Icon name="file-text"/>{uiText('Private files and history')}</button><button role="menuitem" onClick={()=>{setClearPrivateCard(contextEntry.card);setContext(null)}}><Icon name="trash"/>{uiText('Clear private history…')}</button><button role="menuitem" onClick={()=>{setContext(null);editEmployee(contextEntry.card)}}><Icon name="edit"/>{uiText('Edit employee')}</button><button role="menuitem" onClick={()=>{setContext(null);setDeleteEmployee(contextEntry.card)}}><Icon name="trash"/>{uiText('Delete employee')}</button><hr/></>}
      {contextEntry?.kind==='group'&&(contextEntry.group.bot?<><button role="menuitem" onClick={()=>{setContext(null);manageNative(native.catalog?.items.find(item=>item.connectionId===contextEntry.group.id))}}><Icon name="settings-gear"/>{uiText('Native bot settings')}</button><button role="menuitem" onClick={()=>{setContext(null);setBotAction({bot:contextEntry.group,mode:'edit'})}}><Icon name="edit"/>{uiText('Edit bot')}</button><button role="menuitem" onClick={()=>{setContext(null);setBotAction({bot:contextEntry.group,mode:'remove'})}}><Icon name="trash"/>{uiText('Remove bot')}</button><hr/></>:<><button role="menuitem" onClick={()=>{setContext(null);setEditingGroup(contextEntry.group)}}><Icon name="settings-gear"/>{uiText('Manage group')}</button><hr/></>)}
      <button role="menuitem" onClick={()=>update([context.key],{pinned:!preferences(context.key).pinned})}><Icon name="pinned"/>{preferences(context.key).pinned?uiText("Unpin conversation"):uiText("Pin conversation")}</button>
      <button role="menuitem" onClick={()=>update([context.key],{favorite:!preferences(context.key).favorite})}><Icon name="star"/>{preferences(context.key).favorite?uiText("Remove from favorites"):uiText("Add to favorites")}</button>
      {(context.key.startsWith('channel:')&&channels.some(channel=>context.key==='channel:'+channel.id&&channel.unreadCount>0)||social.some(source=>context.key===source.key&&source.unreadCount>0))&&<button role="menuitem" onClick={()=>void markChannelRead(social.find(source=>source.key===context.key)?.channelId??context.key.slice(8),social.find(source=>source.key===context.key)?.id)}><Icon name="check-all"/>{uiText('Mark as read')}</button>}
      <button role="menuitem" onClick={()=>update([context.key],{unread:!preferences(context.key).unread})}><Icon name="mail"/>{preferences(context.key).unread?uiText("Clear unread reminder"):uiText("Mark as unread")}</button>
      {!context.key.startsWith('source:')&&<button role="menuitem" onClick={()=>{void openHubEntity({kind:'library',section:'search'});setContext(null)}}><Icon name="search"/>{uiText("Search conversation history")}</button>}
      {archiveAvailable&&<><hr/><button role="menuitem" onClick={()=>update([context.key],{archived:!preferences(context.key).archived})}><Icon name="archive"/>{preferences(context.key).archived?uiText("Move to inbox"):uiText("Archive conversation")}</button></>}
      <button role="menuitem" onClick={()=>{setSelecting(true);setSelected([context.key]);setContext(null)}}><Icon name="checklist"/>{uiText("Select conversations")}</button>
    </MessageMenu>}
    {active&&(ui.forward||ui.replyTarget)&&<Suspense fallback={null}><ForwardMessageDialog key={ui.replyTarget?'reply':'forward'} store={store} groups={groups}/></Suspense>}
    {active&&channelManager&&<Suspense fallback={null}><ChannelSourcesDialog onClose={()=>setChannelManager(false)}/></Suspense>}
    {active&&newGroup&&<Suspense fallback={null}><GroupEditor store={store} onClose={()=>setNewGroup(false)} onSaved={group=>{setNewGroup(false);chooseScope('all');onGroup(group.id)}}/></Suspense>}
    {active&&employeesOpen&&<Suspense fallback={null}><MessageEmployeesDialog store={store} onClose={()=>setEmployeesOpen(false)} onNew={onNew} onOpen={onOpen} onEdit={editEmployee} onRemove={card=>{setEmployeesOpen(false);setDeleteEmployee(card)}}/></Suspense>}
    {active&&deleteEmployee&&<Suspense fallback={null}><EmployeeDeleteDialog employee={deleteEmployee} onCancel={()=>setDeleteEmployee(null)} onRemove={async deleteWorkspace=>{await api.call('card.remove',{ids:[deleteEmployee.id],deleteWorkspace});if(selectedId===deleteEmployee.id)await api.call('view.open',{kind:'messages'});setDeleteEmployee(null);onRefresh?.()}}/></Suspense>}
    {active&&clearPrivateCard&&<Suspense fallback={null}><ClearPrivateHistoryDialog employeeId={clearPrivateCard.id} employeeTitle={clearPrivateCard.title} workspacePath={clearPrivateCard.cwd} onClose={()=>setClearPrivateCard(null)} onCleared={()=>{void refreshInbox();onRefresh?.()}}/></Suspense>}
    {active&&editingGroup&&<Suspense fallback={null}><GroupEditor group={editingGroup} store={store} onClose={()=>setEditingGroup(null)} onSaved={()=>{setEditingGroup(null);onRefresh?.()}}/></Suspense>}
    {active&&botAction&&<Suspense fallback={null}><BotConnectionDialog {...botAction} onClose={()=>setBotAction(null)} onSaved={()=>{if(botAction.mode==='remove'&&groupId===botAction.bot.id)void api.call('view.open',{kind:'messages'});setBotAction(null);onRefresh?.()}}/></Suspense>}
    {active&&botsOpen&&<Suspense fallback={null}><BotWorkers initialTarget={nativeTarget} onClose={()=>{setBotsOpen(false);void native.refresh()}} onRefresh={()=>{void native.refresh();onRefresh?.()}} onOpen={id=>onGroup(id)}/></Suspense>}
    <div ref={stageRef} className="message-stage">
      {sidebarCollapsed&&<button type="button" className="message-sidebar-expand" data-sidebar-expand="true" aria-label={isZh?'展开会话侧边栏':'Expand conversations sidebar'} title={`${isZh?'展开侧边栏':'Expand sidebar'} (${clientModSymbol()}\\)`} onClick={()=>toggleSidebar(false)}><Icon name="layout-sidebar-left"/>{categoryUnread.all>0&&<span className="message-sidebar-expand-badge">{compactUnreadLabel(categoryUnread.all)}</span>}</button>}
      {convergedOpen?<AllFeedsView channels={channels} store={store} onBack={()=>setConvergedOpen(false)} onOpenChannel={(id,sid)=>{setConvergedOpen(false);void onChannel?.(id,sid)}}/>:children??<div className="message-welcome">
        <div className="message-welcome-art"><span className="message-orbit orbit-one"/><span className="message-orbit orbit-two"/><div className="message-welcome-mark"><Icon name="comment-discussion"/></div>{cards.slice(0,3).map((card,index)=><button className={`message-orbit-person person-${index}`} key={card.id} onClick={()=>onOpen(card)} aria-label={uiText("Start messaging {0}",[card.title])} title={card.title}><MessageAvatar employee={card}/></button>)}</div>
        <span>AEXUS · INTELLIGENCE HUB</span>
        <h2>{uiText("Choose a conversation")}</h2>
        <p>{uiText("Talk privately, coordinate a group, or follow your channels.")}</p>
        <div className="message-welcome-stats" aria-label={isZh?'汇合站实时概览':'Intelligence hub overview'}>
          <span className="message-welcome-stat"><Icon name="robot"/><b>{readyBotCount}</b> {isZh?'就绪 Bot':'ready Bots'}</span>
          <span className="message-welcome-stat"><Icon name="radio-tower"/><b>{channels.length}</b> {isZh?'订阅频道':'channels'}</span>
          {totalUnreadChannelPosts>0&&<span className="message-welcome-stat is-accent"><Icon name="zap"/><b>{compactUnreadLabel(totalUnreadChannelPosts)}</b> {isZh?'未读资讯':'unread posts'}</span>}
        </div>
        <div className="message-welcome-hub-grid">
          {topUnreadChannel?<button type="button" className="message-welcome-hub-card is-highlight" onClick={()=>void onChannel?.(topUnreadChannel.id)}><Icon name="radio-tower"/><span><strong>{topUnreadChannel.name}</strong><small>{isZh?`${compactUnreadLabel(topUnreadChannel.unreadCount)} 条未读更新 · 按 J/K 极速分拣`:`${compactUnreadLabel(topUnreadChannel.unreadCount)} unread · J/K keyboard triage`}</small></span><Icon name="arrow-right"/></button>:<button type="button" className="message-welcome-hub-card" onClick={()=>setChannelManager(true)}><Icon name="radio-tower"/><span><strong>{isZh?'订阅高信噪比信息源':'Subscribe curated feeds'}</strong><small>{isZh?'聚合 X · Telegram · YouTube · Reddit · 知乎':'X · Telegram · YouTube · Reddit · Zhihu'}</small></span><Icon name="arrow-right"/></button>}
          <button type="button" className="message-welcome-hub-card" onClick={()=>void openHubEntity({kind:'library',section:'saved-clips'})}><Icon name="library"/><span><strong>{isZh?'已收藏情报 · Library':'Saved Clips · Library'}</strong><small>{isZh?'沉浸深读、划词高亮与 AI 伴读脑图':'Deep reading, highlights & MindMaps'}</small></span><Icon name="arrow-up-right"/></button>
          <button type="button" className="message-welcome-hub-card" onClick={()=>void openHubEntity({kind:'mission',pageId:'today'})}><Icon name="notebook"/><span><strong>{isZh?'今日情报手记 · Records':'Daily Brief · Records'}</strong><small>{isZh?'结构化议题推进与 24/7 定时巡检简报':'Structured briefs & scheduled radar'}</small></span><Icon name="arrow-up-right"/></button>
          <button type="button" className="message-welcome-hub-card" onClick={()=>{if(sidebarCollapsed)toggleSidebar(false);requestAnimationFrame(()=>{search.current?.focus();search.current?.select()})}}><Icon name="search"/><span><strong>{uiText("Find a conversation")}</strong><small>{isZh?'检索 Bot、协作组或全文历史消息':'Search Bots, groups & message history'}</small></span><Icon name="arrow-right"/></button>
        </div>
        <div className="message-welcome-actions">
          <button onClick={()=>setNewGroup(true)}><Icon name="organization"/>  {uiText("Create a group")} <Icon name="arrow-right"/></button>
        </div>
      </div>}
    </div>
  </div></CanvasMotion.Provider></NativeBotDirectoryContext.Provider></NativeBotManageContext.Provider></ChannelSocialContext.Provider>
},(prev,next)=>{
  if(prev.active===false&&next.active===false)return true
  return (
    prev.active===next.active&&
    prev.language===next.language&&
    prev.actions===next.actions&&
    prev.meta===next.meta&&
    prev.ui===next.ui&&
    prev.pendingQuestions===next.pendingQuestions&&
    prev.store===next.store&&
    prev.sessions===next.sessions&&
    prev.selectedId===next.selectedId&&
    prev.groupId===next.groupId&&
    prev.groups===next.groups&&
    prev.channels===next.channels&&
    prev.channelId===next.channelId&&
    prev.sourceId===next.sourceId&&
    prev.onChannel===next.onChannel&&
    prev.onGroup===next.onGroup&&
    prev.onOpen===next.onOpen&&
    prev.onNew===next.onNew&&
    prev.groupError===next.groupError&&
    prev.onRefresh===next.onRefresh&&
    prev.children===next.children
  )
})

export const MessageView=memo(function MessageView(props:Props){
  const {language}=useI18n()
  const actions=useMessengerActions()!,meta=useMessengerMeta()!,ui=useMessengerUI()!
  const {pending}=useCollaborationStatus()
  return <MessageViewInner {...props} language={language} actions={actions} meta={meta} ui={ui} pendingQuestions={pending}/>
})

export function MessageHeader({employee,session,opening,settings,search,peekOpen,onPeek,onSearch,onFiles,onSettings,onBack,onWorkspace,onProfile}:{employee:StoredSession;session?:Session;opening:boolean;settings:boolean;search:boolean;peekOpen?:boolean;onPeek?:()=>void;onSearch:()=>void;onFiles?:()=>void;onSettings:()=>void;onBack:()=>void;onWorkspace:()=>void;onProfile:()=>void}){
  useI18n()

  const allowed=useContext(CanvasMotion),motion=useMessageAvatarMotion(allowed),state:MessageAvatarState=session?.approvals?.length||session?.error||employee.workspaceError?'attention':session?.busy?'working':'idle'
  return <header className="message-thread-header">
    <button className="message-back" aria-label={uiText("Back to conversations")} onClick={onBack}><Icon name="arrow-left"/></button>
    <button className="message-person" onClick={onProfile} aria-label={uiText("Employee profile")}><CanvasMotion.Provider value={allowed&&motion}><span className="message-header-avatar"><MessageListAvatar avatar={employee.avatar} color={employee.color} state={state} continuous/></span></CanvasMotion.Provider><span><strong>{employee.title}</strong><small><i className={session?.approvals?.length||session?.error||employee.workspaceError?'attention':session?.busy?'working':''}/><span>{opening?uiText("Connecting…"):uiText(messageStatus(employee,session))}</span><b>·</b><span className="message-person-team">{uiText(rolePolicy(employee.managementRole).label)}</span></small></span></button>
    {employee.managementRole==='secretary'&&<MissionStatus employee={employee.id}/>}
    <div className="message-thread-actions" onPointerDownCapture={event=>handleTelegramRipplePointerDown(event,'.message-thread-actions > button')} onClickCapture={event=>handleTelegramRippleClick(event,'.message-thread-actions > button')}><CollaborationHealth/>{onPeek&&<button type="button" className={`private-peek-trigger${session?.busy?' is-busy':''}`} data-private-peek-toggle="true" title={uiText("Peek live tools")} aria-label={uiText("Peek live tools")} aria-expanded={peekOpen} onClick={onPeek}><Icon name="tools"/></button>}<button data-message-search-trigger title={uiText("Search conversation · {0} F",[isClientMac()?'⌘':uiText("Ctrl")])} aria-label={uiText("Search conversation")} aria-expanded={search} onClick={onSearch}><Icon name="search"/></button>{onFiles&&<button title={uiText("Private files and history")} aria-label={uiText("Private files and history")} onClick={onFiles}><Icon name="file-text"/></button>}<span className="message-action-divider"/><button title={uiText("Conversation settings")} aria-label={uiText("Conversation settings")} aria-expanded={settings} onClick={onSettings}><Icon name="settings-gear"/></button><button title={uiText("Agent conversation")} aria-label={uiText("Agent conversation")} onClick={onWorkspace}><Icon name="agent-conversation"/></button><button title={uiText("Employee details")} aria-label={uiText("Employee details")} onClick={onProfile}><Icon name="person"/></button></div>
  </header>
}
export function MessageProfile({employee,store,onClose,onWorkspace}:{employee:StoredSession;store:Store;onClose:()=>void;onWorkspace:()=>void;onEdit?:()=>void}){
 return <Suspense fallback={null}><EmployeeProfile key={employee.id} employee={employee} store={store} onBack={onClose} onWorkspace={onWorkspace} workspace/></Suspense>
}
