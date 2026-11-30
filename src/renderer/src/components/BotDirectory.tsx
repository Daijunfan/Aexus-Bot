import {createContext,useCallback,useEffect,useRef,useState} from 'react'
import type {BotCatalog,NativeBotSummary} from '../../../shared/bot-management'
import type {BotBinding} from '../../../shared/bot-workers'
import {api} from '../api'
import {createRefreshQueue,retainEqual} from '../snapshot'
import {translate as t} from '../i18n'
import {BotAvatar,botProviderLabel} from './BotAvatar'
import {Icon} from './Icon'
import '../styles/bot-directory.css'

export const NativeBotDirectoryContext=createContext<NativeBotSummary[]>([])
export const NativeBotManageContext=createContext<((item?:Pick<NativeBotSummary,'provider'|'nativeId'>)=>void)|null>(null)
export const nativeBotKey=(item:Pick<NativeBotSummary,'provider'|'nativeId'>)=>item.provider+':'+item.nativeId
const binding=(item:NativeBotSummary):BotBinding=>({provider:item.provider,remoteId:item.nativeId,kind:item.kind,role:'worker',grokShape:item.grokShape,grokColor:item.grokColor})
export function NativeBotAvatar({item,items}:{item:NativeBotSummary;items:NativeBotSummary[]}){
 if(item.kind!=='group')return <BotAvatar provider={item.provider} bot={binding(item)}/>
 const members=item.members.flatMap(id=>{const found=items.find(value=>value.provider===item.provider&&value.nativeId===id);return found?[found]:[]}).slice(0,4)
 return <span className="native-bot-group-avatar" data-member-count={members.length}>{members.length?members.map(member=><span key={member.nativeId} data-native-member={member.nativeId}><BotAvatar provider={member.provider} bot={binding(member)}/></span>):<Icon name="organization"/>}</span>
}

type DirectorySubscriber={
 isActive:()=>boolean
 notify:()=>void
}

let cachedBotCatalog:BotCatalog|null=null
let cachedBotError=''
let cachedBotLoading=true
let cachedBotCheckedAt=0
let moduleListenerBound=false
const directorySubscribers=new Set<DirectorySubscriber>()
const directoryVisible=()=>!document.hidden&&document.documentElement.dataset.windowHidden!=='true'&&document.hasFocus()
const canRefreshDirectory=()=>directoryVisible()&&[...directorySubscribers].some(subscriber=>subscriber.isActive())

function isValidBotCatalog(value:unknown):value is BotCatalog{
 if(!value||typeof value!=='object')return false
 const candidate=value as BotCatalog
 return Array.isArray(candidate.providers)&&Array.isArray(candidate.items)&&Boolean(candidate.totals)
}

function notifyActiveBotSubscribers(){
 for(const sub of directorySubscribers){
  if(sub.isActive())sub.notify()
 }
}

const runSharedBotRefresh=createRefreshQueue(async()=>{
 cachedBotLoading=cachedBotCatalog===null
 notifyActiveBotSubscribers()
 try{
  const value=await api.call<BotCatalog>('bot.catalog')
  if(isValidBotCatalog(value)){
   cachedBotCatalog=cachedBotCatalog?retainEqual(cachedBotCatalog,value):value
   cachedBotError=''
   cachedBotCheckedAt=Date.now()
  }
 }catch(cause){
  cachedBotError=(cause as Error).message
 }finally{
  cachedBotLoading=false
  notifyActiveBotSubscribers()
 }
})

function ensureBotDirectoryListener(){
 if(moduleListenerBound||typeof window==='undefined')return
 moduleListenerBound=true
 api.onEvent(event=>{
  if(event.channel==='bot:changed'){
   if(isValidBotCatalog(event.payload)){
    cachedBotCatalog=cachedBotCatalog?retainEqual(cachedBotCatalog,event.payload):event.payload
    cachedBotError=''
    cachedBotLoading=false
    cachedBotCheckedAt=Date.now()
    notifyActiveBotSubscribers()
   }else if(canRefreshDirectory()){
    void runSharedBotRefresh()
   }
  }else if(event.channel==='client:connected'&&canRefreshDirectory()){
   void runSharedBotRefresh()
  }
 })
}

/** Metadata only. No histories, connections, model turns or remote mutations on listing. */
export function useNativeBotDirectory(surfaceActive=true){
 ensureBotDirectoryListener()
 const [,setVersion]=useState(0)
 const surfaceRef=useRef(surfaceActive)
 surfaceRef.current=surfaceActive
 const frozenRef=useRef<{catalog:BotCatalog|null;loading:boolean;error:string}>({
  catalog:cachedBotCatalog,
  loading:cachedBotLoading,
  error:cachedBotError,
 })

 useEffect(()=>{
  const subscriber:DirectorySubscriber={
   isActive:()=>surfaceRef.current,
   notify:()=>setVersion(v=>v+1),
  }
  directorySubscribers.add(subscriber)
  if(surfaceRef.current&&!cachedBotCheckedAt&&directoryVisible()){
   void runSharedBotRefresh()
  }
  const focus=()=>{
   if(!surfaceRef.current)return
   if(directoryVisible()&&Date.now()-cachedBotCheckedAt>30_000){
    void runSharedBotRefresh()
   }
  }
  window.addEventListener('focus',focus)
  return()=>{
   directorySubscribers.delete(subscriber)
   window.removeEventListener('focus',focus)
  }
 },[])

 const wasActiveRef=useRef(surfaceActive)
 useEffect(()=>{
  const becameActive=!wasActiveRef.current&&surfaceActive
  wasActiveRef.current=surfaceActive
  if(surfaceActive&&(becameActive||!cachedBotCheckedAt)&&directoryVisible()){
   void runSharedBotRefresh()
  }
 },[surfaceActive])

 const resolved=surfaceActive
  ?{catalog:cachedBotCatalog,loading:cachedBotLoading,error:cachedBotError}
  :frozenRef.current
 if(surfaceActive){
  frozenRef.current=resolved
 }

 const refresh=useCallback(()=>runSharedBotRefresh(),[])
 return {catalog:resolved.catalog,loading:resolved.loading,error:resolved.error,refresh}
}

export function NativeBotRows({items,directory,opening,disabled,onOpen,onManage}:{items:NativeBotSummary[];directory:NativeBotSummary[];opening:string|null;disabled?:boolean;onOpen:(item:NativeBotSummary)=>void;onManage:(item:NativeBotSummary)=>void}){
 return <>{items.map(item=><div key={nativeBotKey(item)} role="listitem" className="message-contact-wrap message-native-contact" data-native-key={nativeBotKey(item)}>
  <button className="message-contact" data-native-id={item.nativeId} data-native-provider={item.provider} disabled={disabled||opening===nativeBotKey(item)} aria-label={t('Open native conversation {0}',[item.name])} onClick={()=>onOpen(item)}>
   <span className="message-native-avatar"><NativeBotAvatar item={item} items={directory}/></span>
   <span className="message-contact-content"><span className="message-contact-line"><strong>{item.name}</strong><span className="message-role-pill">{botProviderLabel(item.provider)}</span></span><span className="message-contact-line message-contact-preview"><span className="message-snippet">{t(opening===nativeBotKey(item)?'Opening…':item.removed?'Disconnected from Aexus':item.kind==='group'?'Native group':'Native bot')}{item.kind==='group'&&<> · {t(item.members.length===1?'{0} native bot member':'{0} native bot members',[item.members.length])}</>}</span></span></span>
  </button>
  <button className="message-row-menu" disabled={opening===nativeBotKey(item)} aria-label={t('Manage native {0}',[item.name])} title={t('Native bot settings')} onClick={()=>onManage(item)}><Icon name="settings-gear"/></button>
 </div>)}</>
}
