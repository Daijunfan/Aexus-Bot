import { createHash, randomUUID } from 'node:crypto'
import type { BotBinding, BotFile, BotProvider } from '../../shared/bot-workers'
import type { ChatComposerChoice } from '../../shared/chats'
import { BOT_BROWSER_HOMES, botBrowserUrl } from '../../shared/bot-browser'
import { ensureChatsRuntime } from '../chats'
import type { RelayBotOperation } from '../chats/relay-protocol'

export type BrowserBot = { nativeId: string; messagingId: string; name: string; kind: 'private' | 'group'; url: string }
export type RemoteBot={id:string;nativeId?:string;name:string;provider:BotProvider;kind:'private'|'group';browserUrl?:string;participantIds?:string[];grokShape?:string;grokColor?:string}
export type RemoteMessage={version?:number;id:string;revision:string;cursor:string;role:'user'|'assistant';text:string;createdAt:number;visibleTimestamp?:boolean;authorName?:string;requestId?:string;turnId?:string;files:BotFile[]}
export type UploadSource={name:string;bytes:number;mimeType?:string;read:(offset:number,length:number)=>Promise<Buffer>}
type BrowserMessage = { id: string; role: 'user' | 'assistant'; text: string; createdAt?: number; files: Array<{ id: string; url: string; name: string }> }
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const operations = new Map<string, Promise<unknown>>()
const extensionIdentity = new WeakMap<object, string>()
const FILE_LIMIT=20*1024*1024

export function browserUnavailable(message: string, code='BOT_CHROME_UNSUPPORTED') {
 return Object.assign(Error(message),{code,status:code==='BOT_CHROME_REQUIRED'?503:409})
}
async function chromeBridge() {
 const {extBridge}=await ensureChatsRuntime()
 if(!extBridge.connected)throw browserUnavailable('Connect the Aexus Chrome extension and sign in to Dot or Grok.','BOT_CHROME_REQUIRED')
 return extBridge
}
async function inspectInstalledExtension(bridge: Awaited<ReturnType<typeof chromeBridge>>,url:string){
 const {tabId}=await bridge.createTab()
 try{
  await bridge.navigateTab(tabId,url,{waitMs:950})
  const adapter={inputSelectors:['textarea','#prompt-textarea','[contenteditable="true"]'],sendSelectors:['button[aria-label="Send message"]','button[data-testid="send-button"]'],conversationSelectors:['nav a[href]','aside a[href]']}
  const view=await bridge.tabOp<{url:string;input:unknown;sendButton:unknown;visibleButtons:Array<{aria:string;testId:string;text:string}>}>(tabId,'debugTab',{adapter})
  const meta=await bridge.tabOp<{conversations?:Array<{url:string}>}>(tabId,'extractMeta',{adapter}).catch(()=>({conversations:[]}))
  const pathShape=(value:string)=>new URL(value,url).pathname.split('/').map(part=>/^[a-f0-9-]{12,}$/i.test(part)?':id':part).join('/')
  const controls=/^(?:dots?|bots?|grok bots?|new bot|create bot|settings|send(?: message| prompt)?|stop(?: generating)?|发送(?:消息)?|停止(?:生成)?|机器人|小助手)$/i
  return {route:pathShape(view.url),hasComposer:Boolean(view.input),hasSend:Boolean(view.sendButton),links:[...new Set((meta.conversations??[]).map(item=>pathShape(item.url)))].slice(0,35),controls:[...new Set(view.visibleButtons.flatMap(button=>[button.aria,button.text]).filter(text=>controls.test(text)))],relayUpdateRequired:true}
 }finally{await bridge.closeTab(tabId)}
}
export async function chromeConnectionIdentity(provider:BotProvider){
 const bridge=await chromeBridge()
 let id=extensionIdentity.get(bridge)
 if(!id){
  id=randomUUID()
  extensionIdentity.set(bridge,id)
  bridge.once('disconnected',()=>extensionIdentity.delete(bridge))
 }
 return provider+':'+id
}
export async function botPage<T>(provider: BotProvider, value: string, operation: RelayBotOperation, args:Record<string,unknown>={}):Promise<T>{
 const url=botBrowserUrl(provider,value)
 const next=(operations.get(url)??Promise.resolve()).catch(()=>{}).then(async()=>{
  const bridge=await chromeBridge()
  if(args.reuseOnly===true&&!bridge.supports('reuseBotTab'))throw browserUnavailable('The Chrome relay needs an update before watching an open conversation.','BOT_CHROME_UPGRADE_REQUIRED')
  try{return await bridge.botPage<T>(provider,url,operation,args)}
  catch(cause){
   if((cause as Error).message.includes('Unknown RPC method')){
    if(operation==='inspect')return await inspectInstalledExtension(bridge,url) as T
    throw browserUnavailable('Reload Aexus Bot Chats Relay in chrome://extensions to enable Dot and Grok.','BOT_CHROME_UPGRADE_REQUIRED')
   }
   throw cause
  }
 })
 operations.set(url,next)
 try{return await next}finally{if(operations.get(url)===next)operations.delete(url)}
}
export async function browserBotDirectory(provider:BotProvider){
 const items=await botPage<BrowserBot[]>(provider,BOT_BROWSER_HOMES[provider],'directory')
 return items.map(item=>({...item,url:botBrowserUrl(provider,item.url)}))
}
export async function remoteBots(provider:BotProvider):Promise<RemoteBot[]>{
 return (await browserBotDirectory(provider)).map(item=>({id:item.messagingId,nativeId:item.nativeId,provider,name:item.name,kind:item.kind,browserUrl:item.url}))
}
export async function remoteCreate(_name:string,_description:string,_id:string,_members?:string[]):Promise<RemoteBot>{
 throw browserUnavailable('Chrome has no verified creation control for this Bot operation.')
}
function linkedUrl(binding:BotBinding){
 if(!binding.browserUrl)throw browserUnavailable('Link the exact official Bot conversation on the Chats → Dot & Grok page.','BOT_CHROME_LINK_REQUIRED')
 return binding.browserUrl
}
export async function prepareRemote(binding:BotBinding){
 await botPage(binding.provider,linkedUrl(binding),'surface',{confirmedLink:binding.browserLinkConfirmed===true})
}
export async function remoteMessages(binding:BotBinding,_known:Set<string>,reuseOnly=false):Promise<RemoteMessage[]>{
 const rows=await botPage<BrowserMessage[]>(binding.provider,linkedUrl(binding),'history',{confirmedLink:binding.browserLinkConfirmed===true,reuseOnly})
 return toRemoteMessages(rows)
}
function toRemoteMessages(rows:BrowserMessage[]):RemoteMessage[]{
 return rows.map((row,index)=>{
  const files:BotFile[]=row.files.map(file=>({id:file.id,name:file.name,bytes:0,remotePath:JSON.stringify({messageId:row.id,fileId:file.id})}))
  // Conversation order is used when the page omits an individual timestamp.
  return {id:row.id,revision:digest([row.text,files]),cursor:row.id,role:row.role,text:row.text,createdAt:row.createdAt||Date.now()-rows.length+index,visibleTimestamp:Boolean(row.createdAt),files}
 })
}
export async function remoteSend(binding:BotBinding,text:string,_requestId:string,files:Array<{path:string;name:string}>,replyTo?:string,selections?:ChatComposerChoice[]){
 if(replyTo)throw browserUnavailable('This Chrome Bot page has no verified reply-to control. Send a quoted message instead.')
 return await botPage<{id:string;accepted:true}>(binding.provider,linkedUrl(binding),'send',{
  text,files:files.map(file=>({name:file.name,...JSON.parse(file.path)})),confirmedLink:binding.browserLinkConfirmed===true,selections,
 })
}
/** Prepare bytes locally. The Chrome composer performs the upload when it sends. */
export async function remoteUpload(binding:BotBinding,source:UploadSource):Promise<string>{
 linkedUrl(binding)
 if(source.bytes>FILE_LIMIT)throw Error('Chrome Bot attachments are limited to 20 MiB per file.')
 const chunks:Buffer[]=[]
 for(let offset=0;offset<source.bytes;){
  const bytes=await source.read(offset,Math.min(256*1024,source.bytes-offset))
  if(!bytes.length)throw Error('The source attachment changed during preparation.')
  chunks.push(bytes);offset+=bytes.length
 }
 return JSON.stringify({base64:Buffer.concat(chunks).toString('base64'),mimeType:source.mimeType})
}
export async function remoteRead(binding:BotBinding,file:BotFile,offset:number,length:number):Promise<{data:Buffer;totalSize:number;mimeType?:string;name?:string}>{
 let ref:{messageId?:string;fileId?:string}
 try{ref=JSON.parse(file.remotePath)}catch{throw browserUnavailable('Download this legacy attachment from the official Chrome conversation.')}
 if(!ref.messageId||!ref.fileId)throw browserUnavailable('This attachment has no verified Chrome download link.')
 const result=await botPage<{data:string;totalSize:number;mimeType?:string;name?:string}>(binding.provider,linkedUrl(binding),'attachment',{messageId:ref.messageId,fileId:ref.fileId,offset,length,confirmedLink:binding.browserLinkConfirmed===true})
 return {...result,data:Buffer.from(result.data,'base64')}
}
export type RemoteWatch={close:()=>void;wake:(sentId:string)=>void}
export function watchRemote(binding:BotBinding,onMessage:(m:RemoteMessage)=>Promise<void>,onLost:()=>void):RemoteWatch{
 const url=linkedUrl(binding),seen=new Map<string,string>()
 let stopped=false,polling=false,timer:ReturnType<typeof setTimeout>|undefined
 let rapidUntil=0,sentId:string|undefined
 const schedule=(delay:number)=>{
  clearTimeout(timer)
  timer=setTimeout(()=>void poll(),delay);timer.unref()
 }
 const poll=async()=>{
  polling=true
  try{
   if(!operations.has(url)){
    const rapid=Date.now()<rapidUntil
    const current=await botPage<BrowserMessage[]|{rows:BrowserMessage[];generating:boolean}>(binding.provider,url,'history',{
     confirmedLink:binding.browserLinkConfirmed===true,reuseOnly:true,live:rapid,
    })
    const rows=toRemoteMessages(Array.isArray(current)?current:current.rows)
    const sentIndex=rows.findIndex(row=>row.id===sentId)
    if(!Array.isArray(current)&&current.generating)rapidUntil=Math.max(rapidUntil,Date.now()+3800)
    for(const [index,row] of rows.entries()){
     if(stopped)return
     if(seen.get(row.id)===row.revision||(!row.text&&!row.files.length))continue
     if(row.role==='assistant'&&sentIndex>=0&&index>sentIndex)rapidUntil=Date.now()+3800
     seen.set(row.id,row.revision)
     await onMessage(row)
    }
   }
  }catch{if(!stopped)onLost();return}
  finally{polling=false}
  if(!stopped)schedule(Date.now()<rapidUntil?175:2500)
 }
 schedule(2500)
 return {
  close:()=>{stopped=true;clearTimeout(timer)},
  wake:(id)=>{sentId=id;rapidUntil=Date.now()+180000;if(!polling&&!stopped)schedule(0)},
 }
}
