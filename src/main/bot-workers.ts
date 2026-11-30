import {quoteShape,validateQuote} from '../shared/message-quotes'
import {controlChanged} from './conversation-policy'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {APP_HOME} from '../shared/core-paths'
import type {ChatGroup,ChatMessage} from '../shared/chat-groups'
import type {BotFile,BotProvider} from '../shared/bot-workers'
import {DEFAULT_DOT_AVATAR} from '../shared/bot-workers'
import type {MessageAttachment} from '../shared/message-attachments'
import {attachmentPaths,attachmentInfo,fileMime} from '../shared/message-attachments'
import {atomicJson,readJson} from './atomic-file'
import {readStore} from './store'
import {isAppAdministrator,requireAppAdministrator} from './application-authority'
import {requestContext,operatorContext,withCaller,callerEmployee} from './authorization'
import {catalog,catalogReadOnly,indexFile,messages,messagesReadOnly,saveChatMessages,flushGroupIfNotInFlight,cancelGroupPersist,restoreGroupFileFromDisk,reviveGroupCache,emitChatChange,advanceGroupRead} from './chat-group-store'
import {conversationFileEndpoint} from './conversation-workspaces'
import {workspaceFiles} from './files'
import {remoteFiles} from './tunnel'
import type {FileEndpoint} from './transfers'
import {SingleFlight} from './single-flight'
import {removeIndexedConversation} from './message-index-client'
import {botPage,remoteBots,remoteCreate,remoteMessages,remoteRead,remoteSend,remoteUpload,prepareRemote,watchRemote,type RemoteBot,type RemoteMessage,type RemoteWatch} from './bot-bridge/client'
import {manageBotRequest} from './bot-management'
import {getView,setView} from './presentation'
import type {NativeBotProfile} from '../shared/bot-management'
import type {ChatComposerChoice} from '../shared/chats'
import {BOT_BROWSER_HOMES,botBrowserUrl} from '../shared/bot-browser'
import {ensureChatsRuntime} from './chats'
import {cachedComposerChoices,saveComposerChoices} from './chats/composer-cache'

const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const flights=new SingleFlight<any>(),watches=new Map<string,RemoteWatch>(),syncing=new Set<string>()
const removedFile=path.join(APP_HOME,'bot-removed.json')
const removedBots=()=>readJson<Record<string,{group:ChatGroup;removedAt:number}>>(removedFile,()=>({}))
let stopped=true
export const botGroup=(id:unknown)=>typeof id==='string'?catalogReadOnly().groups.find(g=>g.id===id&&g.bot):undefined
export function requireBot(id:unknown){const g=botGroup(id);if(!g)throw Error('Unknown external Worker');if(!isAppAdministrator()&&!g.memberIds.includes(callerEmployee()!.id))throw Error('External Worker access required; ask the user or Secretary to grant it');return g}
export function botDirectTarget(command:string,args:Record<string,any>){return ['direct.send','direct.history','direct.send-status','direct.acknowledge'].includes(command)?botGroup(args.employee):undefined}
function mutate(id:string,fn:(g:ChatGroup)=>void,notify=true){const store=catalog(),g=store.groups.find(g=>g.id===id);if(!g?.bot)throw Error('External Worker no longer exists');fn(g);g.revision++;g.updatedAt=Date.now();atomicJson(indexFile,store,true,'background');if(notify)emitChatChange(id);return g}
function saveMessages(id:string,rows:ChatMessage[],changed:ChatMessage,incoming=false,updated=false){
 if(!botGroup(id))throw Error('External Worker no longer exists')
 saveChatMessages(id,rows,'coalesced')
 mutate(id,g=>{const latest=rows.at(-1)!;g.lastMessage={id:latest.id,sequence:latest.sequence,text:(latest.text||latest.attachments?.map(f=>f.name).join(', ')||'').slice(0,240),createdAt:latest.createdAt,author:latest.author,authorName:latest.authorName};if(incoming)g.lastIncomingSequence=Math.max(g.lastIncomingSequence,changed.sequence)},!updated)
 emitChatChange(id,updated?changed.id:undefined,incoming?changed.id:undefined,updated?'metadata':undefined)
}
function importBot(remote:RemoteBot){
 const current=catalog().groups.find(g=>g.bot?.provider===remote.provider&&(g.bot.remoteId===remote.id||Boolean(remote.nativeId&&g.bot.nativeId===remote.nativeId)||Boolean(remote.browserUrl&&g.bot.browserUrl===remote.browserUrl)))
 if(current)return mutate(current.id,g=>{g.name=g.bot!.displayName??remote.name;g.bot={...g.bot!,nativeId:g.bot!.nativeId??remote.nativeId,browserUrl:remote.browserUrl??g.bot!.browserUrl,browserLinkConfirmed:remote.browserUrl&&remote.browserUrl!==g.bot!.browserUrl?undefined:g.bot!.browserLinkConfirmed,kind:remote.kind,participantIds:remote.participantIds,grokShape:remote.grokShape,grokColor:remote.grokColor}})
 const now=Date.now(),group:ChatGroup={id:'cg_'+randomUUID(),name:remote.name,ownerId:null,adminIds:[],memberIds:[],createdAt:now,updatedAt:now,revision:1,readSequence:0,lastIncomingSequence:0,bot:{provider:remote.provider,remoteId:remote.id,nativeId:remote.nativeId,browserUrl:remote.browserUrl,kind:remote.kind,role:'worker',participantIds:remote.participantIds,grokShape:remote.grokShape,grokColor:remote.grokColor}}
 reviveGroupCache(group.id)
 const store=catalog();store.groups.push(group);atomicJson(indexFile,store,true);emitChatChange(group.id);return group
}
export function listBots(includeRemoved=false){if(includeRemoved)requireAppAdministrator();return [...catalog().groups.filter(g=>g.bot&&(isAppAdministrator()||g.memberIds.includes(callerEmployee()!.id))),...(includeRemoved?Object.values(removedBots()).map(r=>({...r.group,removed:true})):[])].map(g=>({...g,removed:'removed' in g&&g.removed===true?true:undefined,bot:{...g.bot!,localComputer:undefined},conversation:'group:'+g.id,directEmployeeId:g.bot!.kind==='private'?g.id:undefined,workerRole:'worker',automaticRoles:['secretary']}))}
function matchesNative(group:ChatGroup,profile:Pick<NativeBotProfile,'provider'|'nativeId'|'messagingId'>){return group.bot?.provider===profile.provider&&(group.bot.nativeId===profile.nativeId||group.bot.remoteId===profile.messagingId)}
const asRemote=(profile:NativeBotProfile,messagingId=profile.messagingId):RemoteBot=>({id:messagingId!,nativeId:profile.nativeId,name:profile.name,provider:profile.provider,kind:profile.kind,browserUrl:profile.browserUrl,participantIds:profile.members,grokShape:profile.grokShape,grokColor:profile.grokColor})
async function connectManagedBot(profile:NativeBotProfile){
 requireAppAdministrator()
 if(!profile.messagingId)throw Error('Native messaging room is unavailable')
 const removed=removedBots(),record=Object.values(removed).find(record=>matchesNative(record.group,profile))
 if(record&&!catalog().groups.some(group=>group.id===record.group.id)){
  const restored={...record.group,memberIds:[],ownerId:null,adminIds:[],mutes:{},bot:{...record.group.bot!,accessRevision:(record.group.bot!.accessRevision??1)+1}}
  const store=catalog();store.groups.push(restored);atomicJson(indexFile,store,true);delete removed[restored.id];atomicJson(removedFile,removed,true)
  restoreGroupFileFromDisk(restored.id)
 }
 const group=importBot(asRemote(profile));await syncMessages(group.id);await connect(group.id);requireAppAdministrator();return botGroup(group.id)!
}
export function botDirectRequest(command:string,args:Record<string,any>):any{
 const g=requireBot(args.employee)
 if(g.bot!.kind!=='private')throw Error('Use chat.* for native Grok groups')
 if(command==='direct.send')return sendBotMessage({...args,id:g.id})
 const all=messagesReadOnly(g.id),incoming=[...all].reverse().find(m=>m.author.kind==='agent'&&m.author.employeeId===g.id)
 if(command==='direct.send-status'){
  const principal=requestContext().principal,entry=all.find(m=>m.clientMessageId===args.clientMessageId&&JSON.stringify(m.author)===JSON.stringify(principal))
  if(!entry)throw Error('Unknown bot send receipt for this caller')
  return {status:entry.bot?.delivery,directMessageId:entry.id,clientMessageId:entry.clientMessageId,error:entry.bot?.error,executionFailure:entry.bot?.failure}
 }
 if(command==='direct.acknowledge'){
  requireAppAdministrator();const entry=all.find(m=>m.id===args.messageId);if(!entry)throw Error('Unknown private bot message')
  advanceGroupRead(g.id,entry.sequence);return {acknowledged:true,messageId:entry.id}
 }
 if(command==='direct.history'){
  const limit=args.limit??200;if(!Number.isInteger(limit)||limit<1||limit>500)throw Error('limit must be 1..500')
  let page=all.filter(m=>args.before===undefined||m.sequence<args.before)
  if(args.around){const i=page.findIndex(m=>m.id===args.around);if(i<0)throw Error('Unknown bot message');page=page.slice(Math.max(0,i-Math.floor(limit/2)),i+Math.ceil(limit/2))}else page=page.slice(-limit)
  const items=page.map(m=>{const sent=m.author.kind==='operator'||m.bot?.delivery!==undefined,media={images:m.attachments?.filter(a=>a.kind==='image').map(a=>a.path),files:m.attachments?.filter(a=>a.kind==='file')};return {role:sent?'user':'assistant',id:m.id,directSequence:m.sequence,createdAt:m.createdAt,author:m.author,...media,...(sent?{text:m.text}:{blocks:m.text?[{kind:'text',text:m.text}]:[]})}})
  return {items,revision:g.revision,readSequence:g.readSequence,latestIncoming:incoming?{messageId:incoming.id,sequence:incoming.sequence}:undefined,nextBefore:page.length&&all[0]?.sequence<page[0].sequence?page[0].sequence:null}
 }
 throw Error('Unknown external private command')
}
async function receive(id:string,message:RemoteMessage,bootstrap=false){
 const group=botGroup(id);if(!group||!message.text&&!message.files.length)return
 let all=messages(id),matched=all.find(m=>m.bot?.remoteId===message.id||message.role==='user'&&message.requestId&&m.bot?.requestId===message.requestId)
 const dot=group.bot!.provider==='dots',dotReply=dot&&message.role==='assistant'
 if(!matched&&message.role==='user'&&message.visibleTimestamp&&!message.files.length){
  const candidates=all.filter(row=>row.bot?.delivery==='uncertain'&&!row.attachments?.length&&!row.replyTo&&!row.reply
   &&Math.abs(row.createdAt-message.createdAt)<120000&&row.text.trim()===message.text.trim())
  if(candidates.length===1)matched=candidates[0]
 }
 const repairImported=dot&&message.role==='user'&&matched?.clientMessageId==='remote:'+message.id&&matched.text!==message.text
 if(matched?.bot?.revision===message.revision&&!repairImported&&!(dotReply&&matched.editedAt)&&(!message.turnId||matched.bot.turnId===message.turnId)||matched?.bot?.version&&message.version&&matched.bot.version>message.version)return
 // The provider's user echo updates an existing send receipt; it never impersonates a bot reply.
 if(matched&&message.role==='user'){
  if(repairImported){matched.text=message.text;matched.editRevision=(matched.editRevision??0)+1}
  matched.bot={...matched.bot!,remoteId:message.id,revision:message.revision,version:message.version,turnId:message.turnId,delivery:'accepted',error:undefined,...(message.turnId&&group.bot!.issue?.turnId===message.turnId?{failure:group.bot!.issue}:{})};saveMessages(id,all,matched,false,repairImported)
  if(group.bot!.cursor!==message.cursor)mutate(id,g=>{g.bot!.cursor=message.cursor})
  return
 }
 for(const f of message.files)if(f.bytes===0){try{const info=await remoteRead(group.bot!,f,0,1);f.bytes=info.totalSize;f.mimeType??=info.mimeType;if(f.name==='attachment'&&info.name)f.name=info.name}catch{}}
 const files=message.files.map(f=>({...f,mimeType:f.mimeType??(/\.(png|jpe?g|gif|webp)$/i.test(f.name)?'image/'+(f.name.split('.').at(-1)==='jpg'?'jpeg':f.name.split('.').at(-1)):fileMime(f.name))}))
 const attachments:MessageAttachment[]=files.map(f=>({path:'@bot/'+message.id+'/'+hash(f.id).slice(0,24),name:f.name,bytes:f.bytes,mimeType:f.mimeType,kind:f.mimeType.startsWith('image/')?'image':'file'}))
 all=messages(id);matched=all.find(m=>m.bot?.remoteId===message.id)
 if(matched?.bot?.revision===message.revision&&!(dotReply&&matched.editedAt)||matched?.bot?.version&&message.version&&matched.bot.version>message.version)return
 if(message.role==='assistant'&&message.turnId)for(const row of all)if(row.bot?.turnId===message.turnId&&row.bot.failure)delete row.bot.failure
 const entry:ChatMessage=matched??{id:'gm_'+randomUUID(),sequence:(all.at(-1)?.sequence??0)+1,createdAt:message.createdAt,author:message.role==='user'?{kind:'operator'}:{kind:'agent',employeeId:id},authorName:message.role==='user'?'You':message.authorName??group.name,text:message.text,kind:'message',mentions:[],deliveries:[],clientMessageId:'remote:'+message.id,fingerprint:message.revision}
 entry.text=message.text;entry.attachments=attachments;entry.bot={...matched?.bot,remoteId:message.id,revision:message.revision,version:message.version,files,requestId:message.requestId,turnId:message.turnId,...(message.role==='user'?{delivery:'accepted' as const}:{})}
 if(matched){entry.editRevision=(entry.editRevision??0)+1;if(dotReply)delete entry.editedAt}
 else all.push(entry)
 saveMessages(id,all,entry,message.role==='assistant'&&!bootstrap&&!matched,Boolean(matched))
 if(bootstrap)mutate(id,g=>{g.readSequence=Math.max(g.readSequence,entry.sequence);if(message.role==='assistant')g.lastIncomingSequence=Math.max(g.lastIncomingSequence,entry.sequence)})
 if(group.bot!.cursor!==message.cursor)mutate(id,g=>{g.bot!.cursor=message.cursor})
 if(message.role==='assistant'&&group.bot!.issue&&message.createdAt>=group.bot!.issue.at)mutate(id,g=>{delete g.bot!.issue})
}
async function syncMessages(id:string){
 if(syncing.has(id)||!botGroup(id)||messagesReadOnly(id).some(message=>message.bot?.delivery==='sending'))return
 syncing.add(id)
 try{
  const g=botGroup(id)!,known=new Set(messages(id).filter(m=>m.bot).map(m=>m.bot!.remoteId)),bootstrap=!g.bot!.initialized
  if(!g.bot!.browserUrl)return
  for(const m of await remoteMessages(g.bot!,known))await receive(id,m,bootstrap)
  if(!g.bot!.initialized||g.bot!.connection!=='connected'||g.bot!.error)mutate(id,g=>{g.bot!.initialized=true;g.bot!.connection='connected';delete g.bot!.error;delete g.bot!.issue})
 }catch(error){if(botGroup(id))mutate(id,g=>{g.bot!.connection='error';g.bot!.error=(error as Error).message});throw error}
 finally{syncing.delete(id)}
}
async function connect(id:string){
 if(stopped||watches.has(id)||!botGroup(id)?.bot?.browserUrl)return
 // Concurrent refresh/send calls await the same subscription becoming ready.
 return flights.run('watch:'+id,async()=>{
 try{
  const watch=watchRemote(botGroup(id)!.bot!,async m=>{if(!stopped&&!messagesReadOnly(id).some(message=>message.bot?.delivery==='sending'))await withCaller(operatorContext(),()=>receive(id,m)).catch(e=>console.error('[Bot receive]',e.message))},()=>{watches.get(id)?.close();watches.delete(id)})
  if(stopped||!botGroup(id)){watch.close();watches.delete(id)}else watches.set(id,watch)
 }catch{watches.delete(id)}
 })
}
export function startBotWorkers(){
 stopped=false
 for(const g of catalog().groups.filter(g=>g.bot)){const all=messages(g.id);let changed=false;for(const m of all)if(m.bot?.delivery==='sending'){m.bot.delivery='uncertain';m.bot.error='Core stopped before delivery confirmation; inspect the Chrome conversation before sending again';changed=true}if(changed)saveMessages(g.id,all,all.at(-1)!)}
}
export async function stopBotWorkers(){stopped=true;for(const watch of watches.values())watch.close();watches.clear()}
export async function botRequest(command:string,args:Record<string,any>):Promise<any>{
 if(command==='bot.list')return listBots(args.includeRemoved===true)
 requireAppAdministrator()
 if(command==='bot.refresh'){
  const group=requireBot(args.id)
  if(!group.bot!.browserUrl)throw Error('Link the official conversation in Chrome first.')
  await syncMessages(group.id);await connect(group.id)
  return botGroup(group.id)
 }
 if(command==='bot.composer-options'){
  const {id,bot}=requireBot(args.id)
  if(!bot?.browserUrl)throw Error('Link the official conversation in Chrome first.')
  const scope=JSON.stringify(['bot',id,bot.provider,bot.browserUrl])
  const query=args.query??''
  if(args.refresh!==true)return cachedComposerChoices(scope,args.trigger,query)
  const items=await botPage<ChatComposerChoice[]>(bot.provider,bot.browserUrl,'composerOptions',{
   trigger:args.trigger,query,confirmedLink:bot.browserLinkConfirmed===true,
  })
  return saveComposerChoices(scope,args.trigger,query,items)
 }
 if(command==='bot.browser-link'){
  if(args.id!==undefined){
   const group=requireBot(args.id),bot=group.bot!
   if(args.provider!==undefined||args.name!==undefined||args.kind!==undefined)throw Error('Choose an existing conversation or create a new link.')
   if(args.expectedRevision!==(bot.profileRevision??1))throw Error('Conversation settings changed. Open them again before saving.')
   const url=botBrowserUrl(bot.provider,args.url)
   if(catalogReadOnly().groups.some(other=>other.id!==group.id&&other.bot?.browserUrl===url))throw Error('This Chrome link belongs to another saved conversation.')
   await botPage(bot.provider,url,'surface',{confirmedLink:true})
   requireAppAdministrator()
   watches.get(group.id)?.close();watches.delete(group.id)
   return mutate(group.id,saved=>{if(args.expectedRevision!==(saved.bot!.profileRevision??1))throw Error('Conversation settings changed. Open them again before saving.');saved.bot!.browserUrl=url;saved.bot!.browserLinkConfirmed=true;delete saved.bot!.issue;delete saved.bot!.error;saved.bot!.profileRevision=(saved.bot!.profileRevision??1)+1})
  }
  const provider=args.provider as BotProvider,kind=args.kind??'private',name=String(args.name??'').trim()
  if((provider!=='dots'&&provider!=='grok')||!name||kind==='group'&&provider!=='grok'||args.expectedRevision!==undefined)throw Error('Choose a provider, conversation type and name.')
  const url=botBrowserUrl(provider,args.url)
  await botPage(provider,url,'surface',{confirmedLink:true})
  requireAppAdministrator()
  const existing=listBots(true).find(group=>group.bot.browserUrl===url)
  if(existing)return existing.removed?await botRequest('bot.restore',{id:existing.id}):existing
  const now=Date.now(),group:ChatGroup={id:'cg_'+randomUUID(),name,ownerId:null,adminIds:[],memberIds:[],createdAt:now,updatedAt:now,revision:1,readSequence:0,lastIncomingSequence:0,bot:{provider,remoteId:'browser_'+randomUUID(),kind,role:'worker',browserUrl:url,browserLinkConfirmed:true}}
  reviveGroupCache(group.id)
  const store=catalog()
  store.groups.push(group)
  atomicJson(indexFile,store,true)
  emitChatChange(group.id)
  return group
 }
 if(command==='bot.browser-inspect'){
  const provider=args.provider as BotProvider
  return botPage(provider,args.url??BOT_BROWSER_HOMES[provider],'inspect',{match:args.match})
 }
 if(command==='bot.browser-reload'){
  const {extBridge}=await ensureChatsRuntime()
  if(!extBridge.connected)throw Error('Connect the Aexus Chrome extension first.')
  return extBridge.reloadExtension()
 }
 if(command==='bot.browser-open'){
  if(args.id!==undefined&&args.provider!==undefined)throw Error('Choose a saved conversation or a provider.')
  const group=args.id===undefined?undefined:requireBot(args.id)
  const provider:BotProvider=group?.bot!.provider??args.provider
  if(provider!=='dots'&&provider!=='grok')throw Error('Choose Dot or Grok.')
  const url=botBrowserUrl(provider,group?.bot!.browserUrl??BOT_BROWSER_HOMES[provider])
  const {extBridge}=await ensureChatsRuntime()
  if(!extBridge.connected)throw Object.assign(Error('Connect the Aexus Chrome extension to open this webpage.'),{code:'BOT_CHROME_REQUIRED',status:503})
  try {
   await extBridge.openBotPage(provider,url)
  } catch(cause) {
   if((cause as Error).message.includes('Unknown RPC method')) {
    throw Object.assign(Error('Reload Aexus Bot Chats Relay in chrome://extensions, then open the webpage again.'),{code:'BOT_CHROME_UPGRADE_REQUIRED',status:503})
   }
   throw cause
  }
  return {opened:true,url}
 }
 if(['bot.catalog','bot.profile','bot.connect','bot.configure','bot.members','bot.native-create','bot.control','bot.native-delete'].includes(command))return manageBotRequest(command,args,{
  connections:()=>listBots(true),
  updated:profile=>{const g=catalog().groups.find(g=>matchesNative(g,profile));if(g)importBot(asRemote(profile,g.bot!.remoteId))},
  archive:async profile=>{for(const g of catalog().groups.filter(g=>matchesNative(g,profile)))await botRequest('bot.delete',{id:g.id})},
  connect:connectManagedBot
 })
 if(command==='bot.update'){
  const g=requireBot(args.id)
  if(args.expectedRevision!==(g.bot!.profileRevision??1))throw Error('Bot profile changed; reload before saving')
  if(typeof args.name!=='string'||!args.name.trim()||args.name.trim().length>80)throw Error('Choose a bot name up to 80 characters')
  return mutate(g.id,g=>{g.name=args.name.trim();g.bot!.displayName=g.name;g.bot!.profileRevision=(g.bot!.profileRevision??1)+1})
 }
 if(command==='bot.delete'){
  const removed=removedBots();if(removed[args.id]){cancelGroupPersist(String(args.id));const cur=getView();if(cur.chatId===args.id)setView({kind:'chats',chatsSubpage:'dot-grok',shared:cur.shared});return {removed:true,id:args.id}}
  const g=requireBot(args.id),store=catalog();removed[g.id]={group:g,removedAt:Date.now()};atomicJson(removedFile,removed,true)
  watches.get(g.id)?.close();watches.delete(g.id);flushGroupIfNotInFlight(g.id);cancelGroupPersist(g.id);store.groups=store.groups.filter(item=>item.id!==g.id);atomicJson(indexFile,store,true);removeIndexedConversation('group:'+g.id);emitChatChange(g.id);controlChanged('group:'+g.id)
  const cur=getView();if(cur.chatId===g.id)setView({kind:'chats',chatsSubpage:'dot-grok',shared:cur.shared})
  return {removed:true,id:g.id}
 }
 if(command==='bot.restore'){
  if(botGroup(args.id))return botGroup(args.id)
  const removed=removedBots(),record=removed[args.id];if(!record?.group.bot)throw Error('Unknown removed bot')
  const group={...record.group,memberIds:[],ownerId:null,adminIds:[],mutes:{},bot:{...record.group.bot,accessRevision:(record.group.bot.accessRevision??1)+1}}
  const store=catalog();store.groups.push(group);atomicJson(indexFile,store,true);delete removed[args.id];atomicJson(removedFile,removed,true)
  restoreGroupFileFromDisk(group.id)
  emitChatChange(group.id);controlChanged('group:'+group.id);return botGroup(group.id)
 }
 if(command==='bot.sync'){
  const providers=await Promise.all((['dots','grok'] as BotProvider[]).map(async provider=>{
   try{const remote=await remoteBots(provider),removed=Object.values(removedBots()),bots=remote.filter(b=>!removed.some(r=>r.group.bot?.provider===b.provider&&r.group.bot.remoteId===b.id));for(const bot of bots)importBot(bot);return {provider,connected:true,count:bots.length}}
   catch(error){return {provider,connected:false,error:(error as Error).message}}
  }))
  return {providers,conversations:listBots()}
 }
 if(command==='bot.access'){
  let g=requireBot(args.id)
  if(args.employeeIds!==undefined){
   if(args.expectedRevision!==(g.bot!.accessRevision??1))throw Error('Bot access changed; reload before saving')
   if(!Array.isArray(args.employeeIds)||args.employeeIds.length>200||args.employeeIds.some((id:unknown)=>!readStore().sessions.some(c=>c.id===id&&!c.deleting)))throw Error('Choose existing employees')
   g=mutate(g.id,g=>{g.memberIds=[...new Set<string>(args.employeeIds)].filter(id=>readStore().sessions.find(c=>c.id===id)?.managementRole!=='secretary');g.bot!.accessRevision=(g.bot!.accessRevision??1)+1;g.adminIds=[];g.ownerId=null});controlChanged('group:'+g.id)
  }
  return {id:g.id,employeeIds:g.memberIds,revision:g.bot!.accessRevision??1,automaticRoles:['secretary'],employees:readStore().sessions.filter(c=>!c.deleting).map(c=>({id:c.id,title:c.title,role:c.managementRole??'employee',team:c.group}))}
 }
 if(command==='bot.appearance'){
  const g=requireBot(args.id)
  if(args.avatar!==undefined&&args.avatar!==DEFAULT_DOT_AVATAR)throw Error('Dot uses its fixed native OpenAI Codey animation; custom character overrides are unsupported.')
  if(args.avatar!==undefined&&g.bot!.provider!=='dots')throw Error('Grok uses its native appearance')
  if(args.expectedRevision!==undefined&&args.expectedRevision!==(g.bot!.appearanceRevision??1))throw Error('Bot appearance changed; reload before saving')
  return {id:g.id,avatar:g.bot!.provider==='dots'?DEFAULT_DOT_AVATAR:undefined,revision:g.bot!.appearanceRevision??1,editable:false,native:true,renderer:g.bot!.provider==='dots'?'openai-codey':'grok-native'}
 }
 if(command==='bot.create'||command==='bot.group-create'){
  if(typeof args.name!=='string'||!args.name.trim()||args.name.length>80||typeof args.clientRequestId!=='string'||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(args.clientRequestId))throw Error('Provide a name and stable UUID clientRequestId')
  const members=command==='bot.group-create'?args.members?.map((id:string)=>{const g=requireBot(id);if(g.bot!.provider!=='grok'||g.bot!.kind!=='private')throw Error('Choose native Grok bots');return g.bot!.remoteId}):undefined
  if(command==='bot.group-create'&&(!Array.isArray(members)||!members.length||members.length>50))throw Error('Choose 1–50 Grok bots')
  const file=path.join(APP_HOME,'bot-requests.json'),requests=readJson<Record<string,{fingerprint:string;id?:string}>>(file,()=>({})),key=args.clientRequestId,fingerprint=hash([command,args.name,args.description??'',members??null]),previous=requests[key]
  if(previous&&previous.fingerprint!==fingerprint)throw Error('Creation request ID already used with different arguments')
  if(previous?.id&&botGroup(previous.id))return botGroup(previous.id)
  if(previous?.id&&removedBots()[previous.id])throw Error('This bot was removed; use bot.restore to reconnect it')
  requests[key]={fingerprint};atomicJson(file,requests,true)
  return flights.run('create:'+key,async()=>{
   const existing=(await remoteBots('grok')).find(b=>b.id===key)
   if(existing&&(existing.name!==args.name.trim()||existing.kind!==(members?'group':'private')))throw Error('This remote creation identity belongs to another native conversation')
   const remote=existing??await remoteCreate(args.name.trim(),args.description??'',key,members),g=importBot(remote)
   const latest=readJson<typeof requests>(file,()=>({}));latest[key]={fingerprint,id:g.id};atomicJson(file,latest,true)
   await syncMessages(g.id);await connect(g.id);return botGroup(g.id)
  })
 }
 throw Error('Unknown bot command')
}
function sourceFor(group:ChatGroup,value:string):FileEndpoint{
 if(value.startsWith('@workspace/'))return conversationFileEndpoint('group:'+group.id,value)
 if(!isAppAdministrator())throw Error('Upload own files with conversation.upload, then send their @workspace path')
 const root=path.join(APP_HOME,'chats','media',group.id)
 return {root,path:value}
}
async function endpointRead(source:FileEndpoint,operation:string,args:Record<string,unknown>){await source.validate?.(operation,args);return source.read?source.read(operation,args):source.remote?remoteFiles('bot-upload',source.remote,operation,args):workspaceFiles(source.root,operation,args)}
export async function sendBotMessage(args:Record<string,any>):Promise<any>{
 const id=String(args.id??args.employee),g=requireBot(id),principal=requestContext().principal,text=args.text??'',images=attachmentPaths(args.images),files=attachmentPaths(args.files),key=args.clientMessageId??requestContext().requestId
 const selections:ChatComposerChoice[]|undefined=args.composerSelections?.length?args.composerSelections:undefined
 if(selections)requireAppAdministrator()
 if(typeof text!=='string'||text.length>64000||!text.trim()&&!images.length&&!files.length||images.length+files.length>16)throw Error('Provide text, images or files (at most 16)')
 if(typeof key!=='string'||!key.trim()||key.length>160)throw Error('Provide a stable clientMessageId')
 if(args.mode&&args.mode!=='enqueue'&&args.mode!=='send')throw Error('Native bot delivery supports send or enqueue, not steer')
 const quote=args.replyQuote===undefined?undefined:quoteShape(args.replyQuote),original=args.replyTo&&!args.crossReply?messages(id).find(m=>m.id===args.replyTo):undefined
 if(args.replyTo&&!args.crossReply&&!original)throw Error('Unknown bot reply target')
 if(quote&&!args.crossReply){if(!original)throw Error('A selected quote requires a reply target');validateQuote(original.text,quote)}
 const quoted=args.crossReply?.text??quote?.text,remoteText=quoted?quoted.split('\n').map((s:string)=>'> '+s).join('\n')+'\n\n'+text:text
 const fingerprint=hash([text,images,files,args.replyTo??null,quote??null,args.crossReply??null,...(selections?[selections]:[])]),same=(m:ChatMessage)=>m.clientMessageId===key&&JSON.stringify(m.author)===JSON.stringify(principal),previous=messages(id).find(same)
 if(previous){if(previous.fingerprint!==fingerprint)throw Error('Client message ID already used with different content');return {message:previous,sent:previous.bot?.delivery==='accepted',status:previous.bot?.delivery,directMessageId:previous.id,clientMessageId:key}}
 const flightKey='send:'+id+':'+hash([principal,key])
 if(flights.has(flightKey)){await flights.get(flightKey);return sendBotMessage(args)}
 return flights.run(flightKey,async()=>{
  requireBot(id)
  await prepareRemote(g.bot!)
  await connect(id)
  const requestId=randomUUID(),attachmentSources=[...images.map(p=>({p,kind:'image' as const})),...files.map(p=>({p,kind:'file' as const}))],prepared:Array<{descriptor:MessageAttachment;source:FileEndpoint;stat:any}>=[]
  for(const {p,kind} of attachmentSources){const source=sourceFor(g,p),info=await endpointRead(source,'copy-info',{path:source.path});prepared.push({source,stat:info,descriptor:attachmentInfo(p,info,kind,kind==='image'?(/\.png$/i.test(p)?'image/png':'image/jpeg'):undefined)})}
  const all=messages(id)
  const entry:ChatMessage={id:'gm_'+randomUUID(),sequence:(all.at(-1)?.sequence??0)+1,createdAt:Date.now(),author:principal,authorName:callerEmployee()?.title??'You',text,kind:'message',mentions:[],deliveries:[],clientMessageId:key,fingerprint,attachments:prepared.map(p=>p.descriptor),replyTo:args.crossReply?undefined:args.replyTo,...(quote?{replyQuote:quote}:{}),...(args.crossReply?{reply:args.crossReply}:{}),bot:{remoteId:requestId,revision:fingerprint,requestId,delivery:'sending'}}
  all.push(entry);saveMessages(id,all,entry)
  try{
   const uploads:Array<{path:string;name:string}>=[]
   for(const {descriptor,source,stat}of prepared){requireBot(id);const remotePath=await remoteUpload(g.bot!,{...descriptor,read:async(offset,length)=>{requireBot(id);const result=await endpointRead(source,'copy-read',{path:source.path,offset,length});return Buffer.from(result.data,'base64')}});const after=await endpointRead(source,'copy-info',{path:source.path});if(after.bytes!==stat.bytes||after.modifiedAt!==stat.modifiedAt)throw Error('Attachment changed while uploading; the bot message was not sent');uploads.push({path:remotePath,name:descriptor.name})}
   requireBot(id)
   const receipt=await remoteSend(g.bot!,remoteText,requestId,uploads,original?.bot?.remoteId,selections)
   // Re-read: an instant remote reply may have appended while the request was in flight.
   const current=messages(id),saved=current.find(m=>m.id===entry.id)!
   saved.bot={...saved.bot!,remoteId:saved.bot!.remoteId===requestId?receipt.id:saved.bot!.remoteId,delivery:'accepted'};saveMessages(id,current,saved)
   void syncMessages(id).catch(()=>{});await connect(id)
   watches.get(id)?.wake(receipt.id)
   return {message:saved,sent:true,status:'accepted',directMessageId:saved.id,clientMessageId:key}
  }catch(error){
   if(botGroup(id)){
    const current=messages(id),saved=current.find(m=>m.id===entry.id)
    // An uncertain network outcome is never retried automatically with a new remote identity.
    if(saved){saved.bot={...saved.bot!,delivery:'uncertain',error:(error as Error).message};saveMessages(id,current,saved)}
   }
   throw error
  }
 })
}
export function botFileEndpoint(id:string,value:string):FileEndpoint{
 const g=requireBot(id),entry=messages(id).find(m=>m.attachments?.some(a=>a.path===value)),index=entry?.attachments?.findIndex(a=>a.path===value)??-1,file=entry?.bot?.files?.[index]
 if(!file)throw Error('Unknown published bot attachment')
 const context=requestContext()
 let metadata:ReturnType<typeof remoteRead>|undefined
 const info=()=>metadata??=remoteRead(g.bot!,file,0,1).then(value=>{if(!Number.isSafeInteger(value.totalSize)||value.totalSize<0)throw Error('Invalid bot attachment size');return value})
 return {root:'bot:'+id,path:value,name:file.name,read:(operation,args)=>withCaller(context,async()=>{
  requireBot(id);const metadata=await info()
  if(operation==='copy-info')return {exists:true,regular:true,directory:false,symlink:false,bytes:metadata.totalSize,modifiedAt:entry!.createdAt,mode:0o444}
  const data=await remoteRead(g.bot!,file,Number(args.offset??0),Number(args.length??262144));if(data.totalSize!==metadata.totalSize)throw Error('Bot attachment changed while reading')
  return {data:data.data.toString('base64'),bytes:data.data.length,mimeType:data.mimeType??file.mimeType,totalBytes:data.totalSize}
 })}
}
export async function readBotFile(args:Record<string,any>){
 const endpoint=await botFileEndpoint(args.id,args.path),operation=args.operation??'info'
 if(operation==='info')return endpoint.read!('copy-info',{})
 if(operation==='chunk')return endpoint.read!('copy-read',{offset:args.offset??0,length:262144})
 if(!['image','read'].includes(operation))throw Error('Unsupported bot attachment read')
 const info=await endpoint.read!('copy-info',{});if(info.bytes>10*1024*1024)throw Error('Download this attachment with conversation.download')
 const chunks:Buffer[]=[];for(let offset=0;offset<info.bytes;){const c=await endpoint.read!('copy-read',{offset,length:Math.min(262144,info.bytes-offset)});if(!c.bytes)throw Error('Attachment read was interrupted');chunks.push(Buffer.from(c.data,'base64'));offset+=c.bytes}
 const bytes=Buffer.concat(chunks),file=messages(args.id).flatMap(m=>m.attachments??[]).find(f=>f.path===args.path)!
 return operation==='image'?{data:bytes.toString('base64'),mimeType:file.mimeType,bytes:bytes.length}:{content:bytes.toString('utf8'),bytes:bytes.length}
}
