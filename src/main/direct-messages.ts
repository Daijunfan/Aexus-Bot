import {validateMessageImages} from '../shared/message-inline-images'
import {synthesizeLayoutText,validateMessageLayout} from '../shared/message-layout'
import {imageDimensions} from './image-dimensions'
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import {APP_HOME} from '../shared/protocol'
import {DIRECT_ATTACHMENT_PREFIX,DIRECT_UPLOAD_PREFIX,type DirectClearResult,type DirectEntry,type DirectFileItem,type DirectFilePage,type DirectHistory,type DirectReplyReference,type DirectSearchItem,type DirectSearchPage,type DirectStorageInfo} from '../shared/direct-messages'
import {messageLinks,messageReply,messagePreview} from '../shared/messages'
import {attachmentPaths,attachmentInfo,type MessageAttachment} from '../shared/message-attachments'
import type {Item,MessageReply,OutboundReceipt} from '../shared/types'
import type {PrincipalRef} from '../shared/management'
import type {MessageQuote} from '../shared/message-quotes'
import {validateApiArguments} from './api-contract'
import {
 atomicWriteSerializedJson,
 clearBackgroundSync,
 invalidateCachedJsonFile,
 isKnownValidJsonVersion,
 markValidJsonVersion,
 readJson,
 recordValidatedJsonWrite,
 registerFlushHook,
 scheduleBackgroundSync,
} from './atomic-file'
import {authorize,callerEmployee,isAppAdministrator,requestContext} from './authorization'
import {readStoreReadOnly} from './store'
import {employeeWorkspace,executionEmployee} from './workspaces'
import {workspaceFiles,workspacePath} from './files'
import {remoteFiles,closeRemote} from './tunnel'
import {fileVersion} from './read-cache'
import {SingleFlight} from './single-flight'
import type {FileEndpoint} from './transfers'

type AttachmentSource=FileEndpoint&{bytes:number;modifiedAt:number;binding?:string}
type Entry=DirectEntry&{sources?:Record<string,AttachmentSource>}
type State={version:1;revision:number;readSequence:number;entries:Entry[]}
const directory=path.join(APP_HOME,'direct'),mediaDirectory=(employee:string)=>path.join(directory,'media',employee),uploadsDirectory=(employee:string)=>path.join(directory,'uploads',employee),boot=randomUUID(),pending=new SingleFlight<Entry>()
export const directDirectory=directory
export const directMediaRoot=(employee:string)=>mediaDirectory(employee)
let emit:(employee:string)=>void=()=>{},published:(employee:string,reference:DirectReplyReference)=>void=()=>{},acknowledged:(employee:string,reference:DirectReplyReference)=>void=()=>{},cleared:(employee:string)=>void=()=>{}
export function setDirectEmitter(handler:typeof emit){emit=handler}
export function setDirectReplyHandlers(posted:typeof published,read:typeof acknowledged){published=posted;acknowledged=read}
export function setDirectClearHandler(handler:typeof cleared){cleared=handler}
const file=(employee:string)=>path.join(directory,employee+'.json')
const isDirectState=(value:unknown):boolean=>(value as State)?.version===1&&Array.isArray((value as State)?.entries)
const emptyDirectState=():State=>({version:1,revision:0,readSequence:0,entries:[]})

type DirectStateRecord={
 state:State
 dirty:boolean
 diskVer:string
 memRevision:number
 generation:number
}
const DIRECT_COALESCE_MS=16
const directRecords=new Map<string,DirectStateRecord>()
const directGenerations=new Map<string,number>()
const lastDeletedDirectGen=new Map<string,number>()
const pendingDirectTimers=new Map<string,ReturnType<typeof setTimeout>>()
const inFlightDirectWrites=new Map<string,Promise<void>>()
let nextDirectMemRevision=0

function bumpDirectGeneration(employee:string):number{
 const next=(directGenerations.get(employee)??0)+1
 directGenerations.set(employee,next)
 return next
}
function currentDirectGeneration(employee:string):number{
 return directGenerations.get(employee)??0
}
function isDirectDeleted(employee:string):boolean{
 const delGen=lastDeletedDirectGen.get(employee)
 return delGen!==undefined&&delGen===currentDirectGeneration(employee)
}
function wasDirectDeletedSince(employee:string,gen:number):boolean{
 return (lastDeletedDirectGen.get(employee)??0)>gen
}
function cancelDirectTimer(employee:string):void{
 const timer=pendingDirectTimers.get(employee)
 if(timer){clearTimeout(timer);pendingDirectTimers.delete(employee)}
}
function pruneCleanDirectRecords():void{
 if(directRecords.size<=64)return
 for(const [emp,rec] of directRecords){
  if(directRecords.size<=48)break
  if(rec.dirty||pendingDirectTimers.has(emp)||inFlightDirectWrites.has(emp))continue
  directRecords.delete(emp)
 }
}

export function cancelDirectPersist(employee:string):number{
 cancelDirectTimer(employee)
 clearBackgroundSync(file(employee))
 directRecords.delete(employee)
 return bumpDirectGeneration(employee)
}

export function deleteDirectFileSafe(employee:string):void{
 cancelDirectTimer(employee)
 const target=file(employee),old=`${target}.previous`
 invalidateCachedJsonFile(target)
 directRecords.delete(employee)
 directoryStatsCache.clear()
 const gen=bumpDirectGeneration(employee)
 lastDeletedDirectGen.set(employee,gen)
 fs.rmSync(target,{force:true})
 fs.rmSync(old,{force:true})
 const inflight=inFlightDirectWrites.get(employee)
 if(inflight){
  const cleanup=inflight
   .catch(()=>{})
   .then(async()=>{
    if(isDirectDeleted(employee)){
     invalidateCachedJsonFile(target)
     await fs.promises.rm(target,{force:true}).catch(()=>{})
     await fs.promises.rm(old,{force:true}).catch(()=>{})
    }
   })
   .finally(()=>{if(inFlightDirectWrites.get(employee)===cleanup)inFlightDirectWrites.delete(employee)})
  inFlightDirectWrites.set(employee,cleanup)
 }
 emit(employee)
}

export function reviveDirectCache(employee:string):number{
 cancelDirectTimer(employee)
 const target=file(employee)
 invalidateCachedJsonFile(target)
 directRecords.delete(employee)
 directoryStatsCache.clear()
 lastDeletedDirectGen.delete(employee)
 return bumpDirectGeneration(employee)
}

export function restoreDirectFileFromDisk(employee:string):State{
 const gen=reviveDirectCache(employee)
 const target=file(employee)
 const curVer=fileVersion(target)
 const loaded=readJson<State>(target,emptyDirectState,isDirectState)
 if(curVer!=='missing'){
  directRecords.set(employee,{
   state:loaded,
   dirty:false,
   diskVer:curVer,
   memRevision:++nextDirectMemRevision,
   generation:gen,
  })
  pruneCleanDirectRecords()
 }
 emit(employee)
 return loaded
}

export function invalidateDirectConversationCache(employee?:string):void{
 directoryStatsCache.clear()
 if(employee){
  if(fs.existsSync(file(employee))){
   restoreDirectFileFromDisk(employee)
  }else{
   reviveDirectCache(employee)
   emit(employee)
  }
  return
 }
 const targets=new Set<string>([
  ...directRecords.keys(),
  ...lastDeletedDirectGen.keys(),
  ...pendingDirectTimers.keys(),
 ])
 try{
  if(fs.existsSync(directory)){
   for(const name of fs.readdirSync(directory)){
    const m=/^([a-z0-9_-]+)\.json$/i.exec(name)
    if(m)targets.add(m[1])
   }
  }
 }catch{}
 for(const emp of targets){
  if(fs.existsSync(file(emp))){
   restoreDirectFileFromDisk(emp)
  }else{
   reviveDirectCache(emp)
   emit(emp)
  }
 }
}

function writeDirectSync(employee:string,value:State):void{
 cancelDirectTimer(employee)
 const gen=bumpDirectGeneration(employee)
 lastDeletedDirectGen.delete(employee)
 const target=file(employee)
 const contents=JSON.stringify(value)+'\n'
 const newVer=atomicWriteSerializedJson(target,contents,true,'background')
 directRecords.delete(employee)
 directRecords.set(employee,{
  state:value,
  dirty:false,
  diskVer:newVer,
  memRevision:++nextDirectMemRevision,
  generation:gen,
 })
 pruneCleanDirectRecords()
}

async function runSingleAsyncDirectWritePass(employee:string):Promise<boolean>{
 if(isDirectDeleted(employee))return false
 const rec=directRecords.get(employee)
 if(!rec||!rec.dirty)return false
 const targetRev=rec.memRevision
 const gen=rec.generation
 if(gen!==currentDirectGeneration(employee)||isDirectDeleted(employee)){
  return !isDirectDeleted(employee)&&Boolean(directRecords.get(employee)?.dirty)&&!pendingDirectTimers.has(employee)
 }
 const target=file(employee)
 fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700})
 // Deferred JSON.stringify: executed once per coalesced window rather than per synchronous save() call!
 const contents=JSON.stringify(rec.state)+'\n'
 const temp=`${target}.${randomUUID()}.tmp`
 const old=`${target}.previous`
 const oldTemp=`${old}.${randomUUID()}.tmp`
 try{
  if(fs.existsSync(target)&&fs.lstatSync(target).isSymbolicLink())throw Error('Refusing a state-file symlink')
  if(gen!==currentDirectGeneration(employee)||isDirectDeleted(employee)){
   return !isDirectDeleted(employee)&&Boolean(directRecords.get(employee)?.dirty)&&!pendingDirectTimers.has(employee)
  }
  await fs.promises.writeFile(temp,contents,{encoding:'utf8',mode:0o600,flag:'wx'})
  if(gen!==currentDirectGeneration(employee)||isDirectDeleted(employee)){
   return !isDirectDeleted(employee)&&Boolean(directRecords.get(employee)?.dirty)&&!pendingDirectTimers.has(employee)
  }
  if(fs.existsSync(target)){
   const oldVer=fileVersion(target)
   let validPrev=isKnownValidJsonVersion(target,oldVer)
   if(!validPrev&&oldVer!=='missing'){
    try{const cur=await fs.promises.readFile(target,'utf8');JSON.parse(cur);markValidJsonVersion(target,oldVer);validPrev=true}catch{validPrev=false}
   }
   if(gen!==currentDirectGeneration(employee)||isDirectDeleted(employee)){
    return !isDirectDeleted(employee)&&Boolean(directRecords.get(employee)?.dirty)&&!pendingDirectTimers.has(employee)
   }
   if(validPrev){
    try{await fs.promises.link(target,oldTemp)}catch{await fs.promises.copyFile(target,oldTemp,fs.constants.COPYFILE_EXCL)}
    if(gen!==currentDirectGeneration(employee)||isDirectDeleted(employee)){
     if(isDirectDeleted(employee))await fs.promises.rm(old,{force:true}).catch(()=>{})
     return !isDirectDeleted(employee)&&Boolean(directRecords.get(employee)?.dirty)&&!pendingDirectTimers.has(employee)
    }
    await fs.promises.rename(oldTemp,old)
    if(isDirectDeleted(employee)){
     invalidateCachedJsonFile(target)
     await fs.promises.rm(target,{force:true}).catch(()=>{})
     await fs.promises.rm(old,{force:true}).catch(()=>{})
     return false
    }
   }
  }
  if(gen!==currentDirectGeneration(employee)||isDirectDeleted(employee)){
   return !isDirectDeleted(employee)&&Boolean(directRecords.get(employee)?.dirty)&&!pendingDirectTimers.has(employee)
  }
  await fs.promises.rename(temp,target)
  if(isDirectDeleted(employee)){
   invalidateCachedJsonFile(target)
   await fs.promises.rm(target,{force:true}).catch(()=>{})
   await fs.promises.rm(old,{force:true}).catch(()=>{})
   return false
  }
  if(gen!==currentDirectGeneration(employee)){
   const latestAfterRace=directRecords.get(employee)
   if(wasDirectDeletedSince(employee,gen)&&(!latestAfterRace||latestAfterRace.dirty)){
    invalidateCachedJsonFile(target)
    await fs.promises.rm(target,{force:true}).catch(()=>{})
    await fs.promises.rm(old,{force:true}).catch(()=>{})
   }
   if(latestAfterRace){
    if(latestAfterRace.dirty)return !pendingDirectTimers.has(employee)
    if(fileVersion(target)!==latestAfterRace.diskVer){
     latestAfterRace.dirty=true
     return true
    }
   }
   return false
  }
  scheduleBackgroundSync(target)
  const newVer=fileVersion(target)
  recordValidatedJsonWrite(target,newVer,contents)
  const latest=directRecords.get(employee)
  if(latest&&currentDirectGeneration(employee)===gen&&!isDirectDeleted(employee)){
   latest.diskVer=newVer
   if(latest.memRevision===targetRev){
    latest.dirty=false
   }else if(latest.dirty&&!pendingDirectTimers.has(employee)){
    return true
   }
  }
  return false
 }catch(error){
  console.error('[Direct history async save]',employee,(error as Error).message)
  return false
 }finally{
  await fs.promises.rm(temp,{force:true}).catch(()=>{})
  await fs.promises.rm(oldTemp,{force:true}).catch(()=>{})
 }
}

async function performAsyncDirectWrite(employee:string):Promise<void>{
 while(await runSingleAsyncDirectWritePass(employee)){}
}

function enqueueAsyncDirectWrite(employee:string):Promise<void>{
 const prior=inFlightDirectWrites.get(employee)??Promise.resolve()
 const run=prior
  .catch(()=>{})
  .then(()=>performAsyncDirectWrite(employee))
  .finally(()=>{if(inFlightDirectWrites.get(employee)===run)inFlightDirectWrites.delete(employee)})
 inFlightDirectWrites.set(employee,run)
 return run
}

function scheduleDirectWriteTimer(employee:string,delayMs=DIRECT_COALESCE_MS):void{
 if(pendingDirectTimers.has(employee))return
 const timer=setTimeout(()=>{
  pendingDirectTimers.delete(employee)
  enqueueAsyncDirectWrite(employee)
 },delayMs)
 timer.unref?.()
 pendingDirectTimers.set(employee,timer)
}

export function flushDirectIfNotInFlight(employee:string):void{
 if(inFlightDirectWrites.has(employee)||isDirectDeleted(employee))return
 cancelDirectTimer(employee)
 const rec=directRecords.get(employee)
 if(rec?.dirty)writeDirectSync(employee,rec.state)
}

export function flushDirectMessagesSync(targetEmployee?:string):void{
 if(targetEmployee){
  cancelDirectTimer(targetEmployee)
  if(isDirectDeleted(targetEmployee))return
  const rec=directRecords.get(targetEmployee)
  if(rec?.dirty)writeDirectSync(targetEmployee,rec.state)
  return
 }
 for(const emp of [...pendingDirectTimers.keys()])cancelDirectTimer(emp)
 for(const [emp,rec] of [...directRecords.entries()]){
  if(rec.dirty&&!isDirectDeleted(emp))writeDirectSync(emp,rec.state)
 }
}

export async function flushAllPendingDirectMessages():Promise<void>{
 while(true){
  for(const emp of [...pendingDirectTimers.keys()]){
   cancelDirectTimer(emp)
   if(!isDirectDeleted(emp)&&directRecords.get(emp)?.dirty){
    enqueueAsyncDirectWrite(emp)
   }
  }
  for(const [emp,rec] of [...directRecords.entries()]){
   if(rec.dirty&&!isDirectDeleted(emp)&&!inFlightDirectWrites.has(emp)){
    enqueueAsyncDirectWrite(emp)
   }
  }
  if(inFlightDirectWrites.size===0&&pendingDirectTimers.size===0)break
  await Promise.allSettled([...inFlightDirectWrites.values()])
 }
}

export const flushDirectMessages=flushAllPendingDirectMessages
registerFlushHook(()=>flushDirectMessagesSync())

export const directVersion=(employee:string):string=>{
 const target=file(employee)
 if(isDirectDeleted(employee)){
  if(inFlightDirectWrites.has(employee))return 'deleted'
  if(fileVersion(target)==='missing')return 'missing'
  reviveDirectCache(employee)
 }
 const rec=directRecords.get(employee)
 if(rec){
  if(rec.dirty)return `mem:${employee}:${rec.memRevision}`
  const curVer=fileVersion(target)
  if(curVer===rec.diskVer)return curVer
  directRecords.delete(employee)
  return curVer
 }
 return fileVersion(target)
}

const state=(employee:string):State=>{
 const target=file(employee)
 if(isDirectDeleted(employee)){
  if(inFlightDirectWrites.has(employee))return emptyDirectState()
  if(fileVersion(target)==='missing')return emptyDirectState()
  reviveDirectCache(employee)
 }
 const rec=directRecords.get(employee)
 if(rec){
  if(rec.dirty)return rec.state
  const curVer=fileVersion(target)
  if(curVer===rec.diskVer)return rec.state
  directRecords.delete(employee)
 }
 const curVer=fileVersion(target)
 const loaded=readJson<State>(target,emptyDirectState,isDirectState)
 if(curVer!=='missing'&&!isDirectDeleted(employee)){
  directRecords.set(employee,{
   state:loaded,
   dirty:false,
   diskVer:curVer,
   memRevision:++nextDirectMemRevision,
   generation:currentDirectGeneration(employee),
  })
  pruneCleanDirectRecords()
 }
 return loaded
}

function save(employee:string,value:State,mode:'coalesced'|'sync'|boolean|'background'='coalesced'){
 value.revision++
 if(mode==='sync'||mode===true){
  writeDirectSync(employee,value)
  emit(employee)
  return
 }
 const gen=bumpDirectGeneration(employee)
 const prev=directRecords.get(employee)
 directRecords.delete(employee)
 directRecords.set(employee,{
  state:value,
  dirty:true,
  diskVer:prev?.diskVer??'missing',
  memRevision:++nextDirectMemRevision,
  generation:gen,
 })
 pruneCleanDirectRecords()
 scheduleDirectWriteTimer(employee,DIRECT_COALESCE_MS)
 emit(employee)
}
function card(employee:string){const value=readStoreReadOnly().sessions.find(c=>c.id===employee&&!c.deleting);if(!value)throw Error('Unknown employee conversation');return value}
function readable(employee:string){card(employee);authorize('session.transcript',{employee},employee)}
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const directSendKey=(value:string)=>'direct:'+hash(value)
const sameAuthor=(a:PrincipalRef,b:PrincipalRef)=>a.kind===b.kind&&(a.kind==='operator'||b.kind==='agent'&&a.employeeId===b.employeeId)
const binding=(employee:string)=>{const c=executionEmployee(readStoreReadOnly(),card(employee));return JSON.stringify([c.cwd,c.remote??null])}
const effectiveDeliveryState=(entry:Entry)=>entry.delivery?(entry.delivery.boot!==boot&&['preparing','queued'].includes(entry.delivery.state)?'interrupted':entry.delivery.state):undefined
const isUnsentDirectEntry=(entry:Entry)=>{const s=effectiveDeliveryState(entry);return s==='preparing'||s==='queued'||s==='interrupted'}
const body=(entry:Entry):Item=>{
 const images=entry.attachments.filter(attachment=>attachment.kind==='image')
 const dimsEntries=images.filter(a=>typeof a.width==='number'&&typeof a.height==='number').map(a=>[a.path,{width:a.width!,height:a.height!}] as const)
 const media={images:images.map(attachment=>attachment.path),imageNames:images.length?Object.fromEntries(images.map(attachment=>[attachment.path,attachment.name])):undefined,...(dimsEntries.length?{imageDimensions:Object.fromEntries(dimsEntries)}:{}),files:entry.attachments.filter(attachment=>attachment.kind==='file'),...(entry.layout?{layout:entry.layout}:{}),...(entry.visualCards?.length?{visualCards:entry.visualCards}:{})}
 const deliveryState=effectiveDeliveryState(entry)
 return entry.author.kind==='operator'||entry.delivery
 ?{role:'user',id:entry.id,directSequence:entry.sequence,createdAt:entry.createdAt,author:entry.author,text:entry.text,...media,reply:entry.reply,outbound:entry.outbound,delivery:entry.delivery?{state:deliveryState!,error:entry.delivery.error}:undefined}
 :{role:'assistant',id:entry.id,questionId:entry.questionId,author:entry.author,directSequence:entry.sequence,createdAt:entry.createdAt,blocks:entry.text?[{kind:'text',text:entry.text}]:[],...media,reply:entry.reply}
}

/** Public items are an independent ledger, never a projection of native Agent history. */
export function directItems(employee:string){readable(employee);return state(employee).entries.map(body)}
/** Internal read-only snapshot for authorized clone extraction (caller already authorized card.clone). */
export function readDirectItemsForClone(employee:string):Item[]{return state(employee).entries.map(body)}
/** Copy published direct-message history independently for a cloned employee without mutating the source. */
export function copyDirectHistory(sourceId:string,targetId:string):{count:number;lastEntryId?:string}{
 const sourceState=state(sourceId)
 if(!sourceState.entries.length)return {count:0}
 const sourceMediaBase=path.resolve(mediaDirectory(sourceId))
 const targetMediaBase=path.resolve(mediaDirectory(targetId))
 const copiedEntries:Entry[]=sourceState.entries.map(raw=>{
  const cloned=structuredClone(raw)
  delete (cloned as {clientMessageId?:string}).clientMessageId
  if(cloned.delivery){
   const effective=effectiveDeliveryState(raw)??'accepted'
   cloned.delivery={...cloned.delivery,state:effective==='preparing'||effective==='queued'?'accepted':effective,boot}
  }
  if(cloned.sources){
   const nextSources:Record<string,AttachmentSource>={}
   for(const [ref,src] of Object.entries(cloned.sources)){
    if(ref.startsWith(DIRECT_UPLOAD_PREFIX))continue
    if(!src.remote){
     const resolvedRoot=path.resolve(src.root)
     if(resolvedRoot===sourceMediaBase||resolvedRoot.startsWith(sourceMediaBase+path.sep)){
      const relDir=path.relative(sourceMediaBase,resolvedRoot)
      const srcFile=path.join(resolvedRoot,src.path)
      try{
       const st=fs.lstatSync(srcFile)
       if(st.isFile()&&!st.isSymbolicLink()){
        const dstDir=path.join(targetMediaBase,relDir)
        const dstFile=path.join(dstDir,src.path)
        fs.mkdirSync(path.dirname(dstFile),{recursive:true,mode:0o700})
        fs.copyFileSync(srcFile,dstFile)
        const dstStat=fs.lstatSync(dstFile)
        nextSources[ref]={...src,root:dstDir,bytes:dstStat.size,modifiedAt:dstStat.mtimeMs,binding:undefined}
        continue
       }
      }catch{}
     }
    }
    const {binding:_b,...rest}=src
    nextSources[ref]=rest
   }
   cloned.sources=Object.keys(nextSources).length?nextSources:undefined
  }
  return cloned
 })
 const last=copiedEntries[copiedEntries.length-1]
 const targetState:State={version:1,revision:1,readSequence:last?.sequence??0,entries:copiedEntries}
 writeDirectSync(targetId,targetState)
 return {count:copiedEntries.length,lastEntryId:last?.id}
}
/** Materialize any legacy workspace-bound DM attachments locally before migrating an employee off-host/folder. */
export async function materializeLegacyDirectAttachments(employee:string):Promise<number>{
 const current=state(employee)
 if(!current.entries.length)return 0
 const mediaBase=path.resolve(mediaDirectory(employee))
 let migrated=0
 const nextEntries=await Promise.all(current.entries.map(async raw=>{
  if(!raw.sources||!Object.keys(raw.sources).length)return raw
  let changed=false
  const nextSources:Record<string,AttachmentSource>={...raw.sources}
  for(const [ref,src] of Object.entries(raw.sources)){
   if(ref.startsWith(DIRECT_UPLOAD_PREFIX))continue
   const resolvedRoot=src.remote?'':path.resolve(src.root)
   const alreadyLocalMedia=!src.remote&&(resolvedRoot===mediaBase||resolvedRoot.startsWith(mediaBase+path.sep))
   if(alreadyLocalMedia&&!src.binding)continue
   if(alreadyLocalMedia&&src.binding){
    const {binding:_b,...clean}=src
    nextSources[ref]=clean
    changed=true
    migrated++
    continue
   }
   const folder=path.join(mediaDirectory(employee),raw.id)
   const fileUuid=randomUUID()
   try{
    if(src.remote){
     const info=await remoteFiles('direct-mig-'+employee,src.remote,'copy-info',{path:src.path})
     if(!info?.exists||!info.regular||info.symlink)continue
     const stored=await storeRemoteCopy(folder,fileUuid,'direct-mig-'+employee,src.remote,src.path,{...info,exists:true,regular:true,bytes:Number(info.bytes),modifiedAt:Number(info.modifiedAt)},src.name??path.basename(src.path),'file',raw.id)
     nextSources[ref]=stored.source
     changed=true
     migrated++
    }else{
     const srcFull=path.join(src.root,src.path)
     if(!fs.existsSync(srcFull))continue
     const info=workspaceFiles(src.root,'copy-info',{path:src.path})
     if(!info?.exists||!info.regular||info.symlink)continue
     const stored=await storeLocalCopy(folder,fileUuid,srcFull,src.root,src.path,{...info,exists:true,regular:true,bytes:Number(info.bytes),modifiedAt:Number(info.modifiedAt)},src.name??path.basename(src.path),'file',raw.id)
     nextSources[ref]=stored.source
     changed=true
     migrated++
    }
   }catch{
    /* Best-effort: leave unreadable legacy reference intact rather than failing migration. */
   }
  }
  return changed?{...raw,sources:nextSources}:raw
 }))
 closeRemote('direct-mig-'+employee)
 if(migrated>0){
  writeDirectSync(employee,{...current,revision:current.revision+1,entries:nextEntries})
 }
 return migrated
}
/** Remove a target employee's direct-message ledger and copied media (rollback or cleanup). */
export function deleteDirectHistory(employee:string):void{
 deleteDirectFileSafe(employee)
 fs.rmSync(mediaDirectory(employee),{recursive:true,force:true})
 fs.rmSync(uploadsDirectory(employee),{recursive:true,force:true})
}
export function directPublishedEntry(employee:string,id:string){
 readable(employee);const entry=state(employee).entries.find(e=>e.id===id);if(!entry)throw Error('Private message is unavailable')
 return {id:entry.id,sequence:entry.sequence,createdAt:entry.createdAt,author:entry.author,text:entry.text,attachments:entry.attachments,reply:entry.reply}
}
export function directSummary(employee:string){
 const value=state(employee)
 let incoming:Entry|undefined,preview:ReturnType<typeof messagePreview>|undefined
 for(let i=value.entries.length-1;i>=0;i--){
  const entry=value.entries[i]
  if(!incoming&&!entry.delivery&&entry.author.kind==='agent')incoming=entry
  if(!preview&&!isUnsentDirectEntry(entry)){
   const candidate=messagePreview([body(entry)])
   if(candidate.hasMessages)preview=candidate
  }
  if(incoming&&preview)break
 }
 preview??={text:'',role:null,updatedAt:null,hasMessages:false}
 return {...preview,unread:!!incoming&&incoming.sequence>value.readSequence,latestIncoming:incoming?{messageId:incoming.id,sequence:incoming.sequence}:undefined,readSequence:value.readSequence,revision:value.revision}
}
export function directHistory(args:{employee:string;limit?:number;before?:number;around?:string}):DirectHistory{
 readable(args.employee);const value=state(args.employee),limit=args.limit??200
 if(!Number.isInteger(limit)||limit<1||limit>500)throw Error('limit must be 1..500')
 let entries=value.entries.filter(e=>args.before===undefined||e.sequence<args.before)
 if(args.around){const index=entries.findIndex(e=>e.id===args.around);if(index<0)throw Error('Private message is unavailable');const start=Math.max(0,index-Math.floor(limit/2));entries=entries.slice(start,start+limit)}else entries=entries.slice(-limit)
 let latestIncoming:{messageId:string;sequence:number}|undefined
 for(let i=value.entries.length-1;i>=0;i--){const entry=value.entries[i];if(!entry.delivery&&entry.author.kind==='agent'){latestIncoming={messageId:entry.id,sequence:entry.sequence};break}}
 return {items:entries.map(body),revision:value.revision,latestIncoming,readSequence:value.readSequence,nextBefore:entries.length&&value.entries[0].sequence<entries[0].sequence?entries[0].sequence:null,hasNewer:entries.length>0&&value.entries[value.entries.length-1].sequence>entries[entries.length-1].sequence}
}
export function directReply(employee:string,id:string,quote?:MessageQuote):MessageReply{
 readable(employee);const entry=state(employee).entries.find(e=>e.id===id),reply=entry&&messageReply(body(entry),quote)
 if(!reply)throw Error('Private reply target is unavailable')
 return {...reply,conversation:'employee:'+employee,conversationTitle:card(employee).title}
}

const REMOTE_CHUNK=262144
const uploadLocation=(employee:string,reference:string)=>{
 if(!reference.startsWith(DIRECT_UPLOAD_PREFIX))throw Error('Invalid private upload path')
 const rest=reference.slice(DIRECT_UPLOAD_PREFIX.length),slash=rest.indexOf('/')
 if(slash<=0)throw Error('Invalid private upload path')
 const id=rest.slice(0,slash),name=rest.slice(slash+1)
 if(!/^[a-f0-9-]{36}$/i.test(id)||!name||name==='.'||name==='..'||name.includes('/')||name.includes('\\'))throw Error('Invalid private upload path')
 const root=path.join(uploadsDirectory(employee),id)
 return {id,root,name,full:path.join(root,name)}
}
export function directUploadDirectory(employee:string){
 card(employee)
 const id=randomUUID(),root=path.join(uploadsDirectory(employee),id)
 fs.mkdirSync(root,{recursive:true,mode:0o700})
 return {employee,id,root,path:'.',referencePrefix:DIRECT_UPLOAD_PREFIX+id}
}
export function directUploadEndpoint(employee:string,reference:string):FileEndpoint{
 readable(employee);const target=uploadLocation(employee,reference),context=requestContext()
 return {root:target.root,path:target.name,name:target.name,validate:async()=>{
  authorize('session.transcript',{employee},employee,context)
  const info=workspaceFiles(target.root,'copy-info',{path:target.name})
  if(!info.exists||!info.regular||info.symlink)throw Error('Staged private upload is unavailable')
 }}
}
function readImageMeta(res:any):{mimeType?:string;dimensions?:{width:number;height:number}}{
 if(!res)return {}
 const dims=typeof res.width==='number'&&typeof res.height==='number'?{width:res.width,height:res.height}:typeof res.data==='string'?imageDimensions(Buffer.from(res.data,'base64')):undefined
 return {mimeType:res.mimeType,dimensions:dims}
}
async function storeLocalCopy(folder:string,fileUuid:string,sourceFull:string,sourceRoot:string,sourcePath:string,info:{bytes:number;modifiedAt:number},name:string,kind:'image'|'file',id:string,mimeType?:string,dimensions?:{width:number;height:number}){
 fs.mkdirSync(folder,{recursive:true,mode:0o700})
 const target=path.join(folder,fileUuid),reference=DIRECT_ATTACHMENT_PREFIX+id+'/'+fileUuid
 await fs.promises.copyFile(sourceFull,target,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE)
 await fs.promises.chmod(target,0o600)
 const after=workspaceFiles(sourceRoot,'copy-info',{path:sourcePath})
 if(!after.exists||!after.regular||after.bytes!==info.bytes||after.modifiedAt!==info.modifiedAt)throw Error('Attachment changed while sending; retry with the unchanged file')
 const copied=workspaceFiles(folder,'copy-info',{path:fileUuid})
 const descriptor={...attachmentInfo(name,info,kind,mimeType,dimensions),path:reference}
 return {descriptor,source:{root:folder,path:fileUuid,name:descriptor.name,bytes:Number(copied.bytes),modifiedAt:Number(copied.modifiedAt)} as AttachmentSource}
}
async function storeRemoteCopy(folder:string,fileUuid:string,sessionKey:string,remote:NonNullable<FileEndpoint['remote']>,sourcePath:string,info:{bytes:number;modifiedAt:number},name:string,kind:'image'|'file',id:string,mimeType?:string,dimensions?:{width:number;height:number}){
 fs.mkdirSync(folder,{recursive:true,mode:0o700})
 const target=path.join(folder,fileUuid),reference=DIRECT_ATTACHMENT_PREFIX+id+'/'+fileUuid
 const fd=await fs.promises.open(target,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL,0o600)
 try{
  let offset=0
  while(offset<info.bytes){
   requestContext().signal?.throwIfAborted()
   const chunk=await remoteFiles(sessionKey,remote,'copy-read',{path:sourcePath,offset,length:Math.min(REMOTE_CHUNK,info.bytes-offset)})
   const buffer=Buffer.from(chunk.data,'base64')
   if(!buffer.length)throw Error('Remote attachment ended unexpectedly')
   await fd.write(buffer,0,buffer.length,offset)
   offset+=buffer.length
  }
 }finally{await fd.close()}
 const after=await remoteFiles(sessionKey,remote,'copy-info',{path:sourcePath})
 if(!after.exists||!after.regular||after.bytes!==info.bytes||after.modifiedAt!==info.modifiedAt)throw Error('Attachment changed while sending; retry with the unchanged file')
 const copied=workspaceFiles(folder,'copy-info',{path:fileUuid})
 const descriptor={...attachmentInfo(name,info,kind,mimeType,dimensions),path:reference}
 return {descriptor,source:{root:folder,path:fileUuid,name:descriptor.name,bytes:Number(copied.bytes),modifiedAt:Number(copied.modifiedAt)} as AttachmentSource}
}

/** Private media is always materialized under APP_HOME/direct on Mac, decoupled from workspace. */
async function attachments(employee:string,id:string,images:unknown,files:unknown){
 const photos=attachmentPaths(images),docs=attachmentPaths(files)
 const sources:Record<string,AttachmentSource>={},result:MessageAttachment[]=[]
 let stampBinding:string|undefined
 const folder=path.join(mediaDirectory(employee),id)
 try{
 for(const [value,kind]of [...photos.map(p=>[p,'image'] as const),...docs.map(p=>[p,'file'] as const)]){
  requestContext().signal?.throwIfAborted();readable(employee)
  const fileUuid=randomUUID()
  if(value.startsWith(DIRECT_UPLOAD_PREFIX)){
   const upload=uploadLocation(employee,value),info=workspaceFiles(upload.root,'copy-info',{path:upload.name})
   if(!info.exists||!info.regular||info.symlink)throw Error('Only existing regular files can be sent')
   const meta=kind==='image'?readImageMeta(workspaceFiles(upload.root,'read-image',{path:upload.name})):{}
   const stored=await storeLocalCopy(folder,fileUuid,upload.full,upload.root,upload.name,info,upload.name,kind,id,meta.mimeType,meta.dimensions)
   sources[stored.descriptor.path]=stored.source;result.push(stored.descriptor)
   continue
  }
  if(value.startsWith(DIRECT_ATTACHMENT_PREFIX)){
   const existing=directFileEndpoint(employee,value);await existing.validate?.('copy-info',{path:existing.path})
   const name=existing.name??path.basename(existing.path)
   if(existing.remote){
    const info=await remoteFiles('direct-post-'+id,existing.remote,'copy-info',{path:existing.path})
    if(!info.exists||!info.regular||info.symlink)throw Error('Only existing regular files can be sent')
    const meta=kind==='image'?readImageMeta(await remoteFiles('direct-post-'+id,existing.remote,'read-image',{path:existing.path})):{}
    const stored=await storeRemoteCopy(folder,fileUuid,'direct-post-'+id,existing.remote,existing.path,info,name,kind,id,meta.mimeType,meta.dimensions)
    sources[stored.descriptor.path]=stored.source;result.push(stored.descriptor)
   }else{
    const info=workspaceFiles(existing.root,'copy-info',{path:existing.path})
    if(!info.exists||!info.regular||info.symlink)throw Error('Only existing regular files can be sent')
    const meta=kind==='image'?readImageMeta(workspaceFiles(existing.root,'read-image',{path:existing.path})):{}
    const stored=await storeLocalCopy(folder,fileUuid,path.join(existing.root,existing.path),existing.root,existing.path,info,name,kind,id,meta.mimeType,meta.dimensions)
    sources[stored.descriptor.path]=stored.source;result.push(stored.descriptor)
   }
   continue
  }
  const roStore=readStoreReadOnly(),c=executionEmployee(roStore,card(employee)),root=employeeWorkspace(roStore,c.cwd,c.id)
  if(stampBinding===undefined)stampBinding=binding(employee)
  const request=(operation:string)=>c.remote?remoteFiles('direct-post-'+id,c.remote,operation,{path:value}):Promise.resolve(workspaceFiles(root,operation,{path:value}))
  const info=await request('copy-info');if(!info.exists||!info.regular||info.symlink)throw Error('Only existing regular files can be sent')
  const meta=kind==='image'?readImageMeta(await request('read-image')):{}
  const stored=c.remote
   ?await storeRemoteCopy(folder,fileUuid,'direct-post-'+id,c.remote,value,info,value,kind,id,meta.mimeType,meta.dimensions)
   :await storeLocalCopy(folder,fileUuid,workspacePath(root,value),root,value,info,value,kind,id,meta.mimeType,meta.dimensions)
  sources[stored.descriptor.path]=stored.source;result.push(stored.descriptor)
 }
 if(stampBinding!==undefined&&binding(employee)!==stampBinding)throw Error('Employee workspace changed while sending')
 return {attachments:result,sources}
 }finally{
  closeRemote('direct-post-'+id)
 }
}
async function append(employee:string,args:Record<string,any>,author:PrincipalRef,incoming:boolean){
 readable(employee);const rawText=args.text??'',images=attachmentPaths(args.images),files=attachmentPaths(args.files),key=args.clientMessageId
 if(typeof rawText!=='string')throw Error('Provide text, images or files')
 const layout=validateMessageLayout(args.layout,images.length)
 const text=synthesizeLayoutText(rawText,layout)
 if(text.length>(incoming?100000:64000)||!text.trim()&&!images.length&&!files.length)throw Error('Provide text, images or files')
 if(typeof key!=='string'||!key||key!==key.trim()||key.length>160)throw Error('Provide a stable clientMessageId')
 validateMessageImages(text,images.length,layout)
 const fingerprint=hash([text,images,files,layout??null,args.replyTo??null,args.replyQuote??null,args.replyConversation??null]),find=()=>state(employee).entries.find(e=>sameAuthor(e.author,author)&&!!e.delivery===incoming&&e.clientMessageId===key),previous=find()
 if(previous){if(previous.fingerprint!==fingerprint)throw Error('Client message ID already used for different private content');return previous}
 const result=await pending.run(employee+'/'+hash([author,key,incoming]),async()=>{
  const known=find();if(known){if(known.fingerprint!==fingerprint)throw Error('Client message ID already used for different private content');return known}
  const id='dm_'+randomUUID()
  try{
   const media=await attachments(employee,id,images,files)
   authorize(incoming?'direct.send':'direct.post',{employee},employee);readable(employee)
   const reply=args.resolvedReply??(args.replyTo?directReply(employee,args.replyTo,args.replyQuote):undefined),value=state(employee),initialDeliveryState=args.initialDeliveryState==='queued'?'queued':'preparing',entry:Entry={id,sequence:(value.entries.at(-1)?.sequence??0)+1,createdAt:Date.now(),author,text,clientMessageId:key,fingerprint,...media,...(layout?{layout}:{}),...(reply?{reply}:{}),...(incoming?{delivery:{state:initialDeliveryState,boot}}:{})}
   value.entries.push(entry);save(employee,value);if(!incoming)published(employee,{messageId:entry.id,sequence:entry.sequence});return entry
  }catch(error){fs.rmSync(path.join(directory,'media',employee,id),{recursive:true,force:true});throw error}
 });if(result.fingerprint!==fingerprint)throw Error('Client message ID already used for different private content');return result
}
export async function postDirectMessage(args:Record<string,any>){
 for(const key of Object.keys(args))if(!['text','images','files','layout','replyTo','replyQuote','clientMessageId'].includes(key))throw Error('Unknown direct.post field: '+key)
 const principal=requestContext().principal;if(principal.kind!=='agent')throw Error('direct.post publishes the authenticated employee’s own private reply; use direct.send for user input')
 const entry=await append(principal.employeeId,args,principal,false);return {sent:true,id:entry.id,sequence:entry.sequence,conversation:'employee:'+principal.employeeId,createdAt:entry.createdAt,attachments:entry.attachments,...(entry.layout?{layout:entry.layout}:{})}
}
export function linkDirectQuestion(employee:string,messageId:string,questionId:string){const value=state(employee),entry=value.entries.find(entry=>entry.id===messageId);if(!entry)throw Error('Question publication is unavailable');entry.questionId=questionId;save(employee,value)}
export async function publishDirectVisual(
 employee:string,
 options:{
  text?:string
  pngBuffers?:Array<{name:string;buffer:Buffer;mimeType?:string}>
  visualCards?:import('../shared/visual-cards').MessageVisualCard[]
  clientMessageId?:string
 },
){
 card(employee)
 const principal=requestContext().principal
 const admin=isAppAdministrator(principal)
 if(principal.kind==='agent'&&!admin&&principal.employeeId!==employee)throw Error('Employees may only publish visual cards to their own private conversation')
 readable(employee)
 const text=(options.text??'').trim()
 const cards=options.visualCards??[]
 const pngs=options.pngBuffers??[]
 if(!text&&!cards.length&&!pngs.length)throw Error('Provide text, image or visual card content')
 const key=options.clientMessageId??('visual_'+randomUUID())
 const existing=state(employee).entries.find(e=>sameAuthor(e.author,principal)&&e.clientMessageId===key)
 if(existing)return {sent:true,id:existing.id,sequence:existing.sequence,conversation:'employee:'+employee,createdAt:existing.createdAt,attachments:existing.attachments,visualCards:existing.visualCards??[]}
 const id='dm_'+randomUUID()
 const folder=path.join(mediaDirectory(employee),id)
 const storedAttachments:MessageAttachment[]=[]
 const sources:Record<string,AttachmentSource>={}
 try{
  if(pngs.length){
   fs.mkdirSync(folder,{recursive:true,mode:0o700})
   for(const [index,item] of pngs.entries()){
    const fileUuid=randomUUID()+'.png'
    const target=path.join(folder,fileUuid)
    await fs.promises.writeFile(target,item.buffer,{mode:0o600})
    const stat=workspaceFiles(folder,'copy-info',{path:fileUuid})
    const ref=DIRECT_ATTACHMENT_PREFIX+id+'/'+fileUuid
    const safeName=(item.name||`snapshot-${index+1}.png`).replace(/[^a-zA-Z0-9._\u4e00-\u9fa5-]/g,'_')
    const descriptor={...attachmentInfo(safeName,stat,'image',item.mimeType??'image/png'),path:ref}
    storedAttachments.push(descriptor)
    sources[ref]={root:folder,path:fileUuid,name:descriptor.name,bytes:Number(stat.bytes),modifiedAt:Number(stat.modifiedAt)}
   }
  }
  const value=state(employee)
  const resolvedCards=cards.map(c=>({
   ...c,
   images:c.images?.map((img,idx)=>img.path||!storedAttachments[idx]?img:{...img,path:storedAttachments[idx].path}),
  }))
  const fingerprint=hash([text,storedAttachments.map(a=>a.path),resolvedCards.map(c=>c.id)])
  const entry:Entry={
   id,
   sequence:(value.entries.at(-1)?.sequence??0)+1,
   createdAt:Date.now(),
   author:principal,
   text,
   attachments:storedAttachments,
   sources,
   ...(resolvedCards.length?{visualCards:resolvedCards}:{}),
   clientMessageId:key,
   fingerprint,
  }
  value.entries.push(entry)
  save(employee,value)
  if(principal.kind==='agent')published(employee,{messageId:entry.id,sequence:entry.sequence})
  return {sent:true,id:entry.id,sequence:entry.sequence,conversation:'employee:'+employee,createdAt:entry.createdAt,attachments:entry.attachments,visualCards:entry.visualCards??[]}
 }catch(error){
  fs.rmSync(folder,{recursive:true,force:true})
  throw error
 }
}
export function updateDirectVisualCard(
 employee:string,
 messageId:string,
 cardId:string,
 patch:(card:import('../shared/visual-cards').MessageVisualCard)=>import('../shared/visual-cards').MessageVisualCard,
){
 const value=state(employee)
 const entry=value.entries.find(e=>e.id===messageId)
 if(!entry?.visualCards?.length)return false
 let changed=false
 entry.visualCards=entry.visualCards.map(c=>{
  if(c.id!==cardId)return c
  changed=true
  return patch(c)
 })
 if(changed)save(employee,value)
 return changed
}
export async function prepareDirectInput(employee:string,args:Record<string,any>){if(!isAppAdministrator())throw Error('Only the user or Secretary may send private user input');return append(employee,args,requestContext().principal,true)}
export function updateDirectInput(employee:string,id:string,patch:Partial<DirectEntry>){const value=state(employee),index=value.entries.findIndex(e=>e.id===id&&e.delivery);if(index<0)return;value.entries[index]={...value.entries[index],...patch};save(employee,value)}
export function dispatchDirectInput(employee:string,id:string,taskId:string){
 const value=state(employee),index=value.entries.findIndex(e=>e.id===id&&e.delivery)
 if(index<0)return
 const current=value.entries[index],wasQueued=current.delivery?.state==='queued',notLast=index<value.entries.length-1
 const nextSequence=notLast?(value.entries.at(-1)!.sequence+1):current.sequence
 const updated:Entry={...current,sequence:nextSequence,createdAt:wasQueued||notLast?Date.now():current.createdAt,nativeTaskId:taskId,outbound:{...current.outbound,taskId}}
 if(notLast){value.entries.splice(index,1);value.entries.push(updated)}else value.entries[index]=updated
 save(employee,value)
}
export function directDelivery(employee:string,id:string,status:NonNullable<DirectEntry['delivery']>['state'],error?:string){
 const value=state(employee),index=value.entries.findIndex(e=>e.id===id&&e.delivery)
 if(index<0)return
 const current=value.entries[index].delivery
 if(status==='queued'&&current&&['accepted','failed','interrupted'].includes(current.state))return
 if(current?.state===status&&current.boot===boot&&(current.error??undefined)===(error??undefined))return
 value.entries[index]={...value.entries[index],delivery:{state:status,boot,...(error?{error}:{})}}
 save(employee,value)
}
export function recordDirectReceipt(employee:string,taskId:string,stage:'delivered'|'read'){
 const value=state(employee),entry=value.entries.find(e=>e.outbound?.taskId===taskId);if(!entry)return
 entry.outbound={...entry.outbound!,deliveredAt:entry.outbound!.deliveredAt??Date.now(),...(stage==='read'?{readAt:entry.outbound!.readAt??Date.now()}:{})};save(employee,value)
}
export function advanceDirectRead(employee:string,reference:DirectReplyReference){
 const value=state(employee),entry=value.entries.find(e=>e.id===reference.messageId&&e.sequence===reference.sequence&&!e.delivery&&e.author.kind==='agent'&&e.author.employeeId===employee)
 if(!entry)return false;if(value.readSequence<entry.sequence){value.readSequence=entry.sequence;save(employee,value,'background')}return true
}
export function acknowledgeDirect(args:{employee:string;messageId:string}){
 if(!isAppAdministrator())throw Error('Only the user or Secretary may acknowledge private messages');readable(args.employee)
 const entry=state(args.employee).entries.find(e=>e.id===args.messageId&&!e.delivery&&e.author.kind==='agent');if(!entry)throw Error('Incoming private message is unavailable')
 const reference={messageId:entry.id,sequence:entry.sequence};advanceDirectRead(args.employee,reference);acknowledged(args.employee,reference);return {acknowledged:true,...reference}
}
function resolveDirectAttachmentSource(employee:string,reference:string,source:AttachmentSource):AttachmentSource{
 if(source.remote)return source
 if(fs.existsSync(path.join(source.root,source.path)))return source
 if(reference.startsWith(DIRECT_ATTACHMENT_PREFIX)){
  const rest=reference.slice(DIRECT_ATTACHMENT_PREFIX.length),slash=rest.indexOf('/')
  const dmId=slash>0?rest.slice(0,slash):''
  if(dmId&&!dmId.includes('..')&&!dmId.includes('/')&&!dmId.includes('\\')){
   const canonicalRoot=path.join(mediaDirectory(employee),dmId)
   if(fs.existsSync(path.join(canonicalRoot,source.path)))return {...source,root:canonicalRoot}
  }
 }
 const normalized=source.root.replaceAll('\\','/'),marker='/direct/media/'+employee+'/'
 const idx=normalized.lastIndexOf(marker)
 if(idx>=0){
  const dmTail=normalized.slice(idx+marker.length)
  if(dmTail&&!dmTail.includes('..')){
   const rebasedRoot=path.join(mediaDirectory(employee),dmTail)
   if(fs.existsSync(path.join(rebasedRoot,source.path)))return {...source,root:rebasedRoot}
  }
 }
 return source
}
const normalizeBindingHome=(value:string)=>{
 try{
  const parsed=JSON.parse(value)
  if(!Array.isArray(parsed)||parsed.length!==2)return value
  const [cwd,remote]=parsed
  if(!remote||typeof remote!=='object')return value
  const nextRemote={...remote as Record<string,unknown>}
  for(const key of ['identityFile','knownHosts','sshConfig']){
   const v=nextRemote[key]
   if(typeof v==='string'){
    const norm=v.replaceAll('\\','/'),idx=norm.indexOf('/cloud-hosts/ssh/')
    if(idx>=0)nextRemote[key]=path.join(APP_HOME,norm.slice(idx+1))
   }
  }
  return JSON.stringify([cwd,nextRemote])
 }catch{return value}
}
const sameBinding=(actual:string,expected:string)=>actual===expected||normalizeBindingHome(actual)===normalizeBindingHome(expected)
export function directFileEndpoint(employee:string,reference:string):FileEndpoint{
 readable(employee);const rawSource=state(employee).entries.flatMap(e=>Object.entries(e.sources??{})).find(([key])=>key===reference)?.[1]
 if(!rawSource)throw Error('Only published private attachments are readable')
 const source=resolveDirectAttachmentSource(employee,reference,rawSource)
 const context=requestContext()
 return {...source,validate:async()=>{
  authorize('session.transcript',{employee},employee,context);if(source.binding&&!sameBinding(binding(employee),source.binding))throw Error('The attachment’s execution host or workspace changed')
  const info=source.remote?await remoteFiles('direct-file-'+employee,source.remote,'copy-info',{path:source.path}):workspaceFiles(source.root,'copy-info',{path:source.path})
  if(!info.regular||info.bytes!==source.bytes||Math.abs(Number(info.modifiedAt)-Number(source.modifiedAt))>2)throw Error('Published attachment is unavailable or changed; ask the sender to publish it again')
 }}
}

const attachmentHashId=(value:string)=>'attachment:'+createHash('sha256').update(value).digest('hex').slice(0,32)
const entryRole=(entry:Entry):'user'|'assistant'=>entry.author.kind==='operator'||!!entry.delivery?'user':'assistant'
const sourceAvailable=(entry:Entry,reference:string)=>{const rawSource=entry.sources?.[reference];if(!rawSource)return false;if(rawSource.remote)return true;const emp=entry.author.kind==='agent'?entry.author.employeeId:undefined;const resolved=emp?resolveDirectAttachmentSource(emp,reference,rawSource):rawSource;if(fs.existsSync(path.join(resolved.root,resolved.path)))return true;if(reference.startsWith(DIRECT_ATTACHMENT_PREFIX)){const rest=reference.slice(DIRECT_ATTACHMENT_PREFIX.length),slash=rest.indexOf('/'),dmId=slash>0?rest.slice(0,slash):'';const normalized=rawSource.root.replaceAll('\\','/'),m=normalized.match(/\/direct\/media\/([^/]+)\//);if(dmId&&m?.[1]){const alt=path.join(mediaDirectory(m[1]),dmId,rawSource.path);if(fs.existsSync(alt))return true}}return false}
function resolveTargetEmployee(employee?:unknown){
 if(typeof employee==='string'&&employee.trim())return employee.trim()
 const caller=callerEmployee(requestContext().principal);if(caller)return caller.id
 throw Error('Specify --employee')
}
function directoryStats(root:string):{files:number;bytes:number}{
 if(!fs.existsSync(root))return {files:0,bytes:0}
 let files=0,bytes=0
 const walk=(current:string)=>{
  for(const entry of fs.readdirSync(current,{withFileTypes:true})){
   if(entry.isSymbolicLink())continue
   const full=path.join(current,entry.name)
   if(entry.isDirectory())walk(full)
   else if(entry.isFile()){files++;bytes+=fs.lstatSync(full).size}
  }
 }
 walk(root);return {files,bytes}
}
type DirectoryStats={mtimeMs:number;files:number;bytes:number}
const directoryStatsCache=new Map<string,DirectoryStats>()
const yieldEventLoop=()=>new Promise<void>(resolve=>setImmediate(resolve))
/** Non-blocking walk with a per-directory memo keyed by the directory's own mtime. */
async function directoryStatsAsync(root:string):Promise<{files:number;bytes:number}>{
 let processed=0
 const visit=async(current:string):Promise<{files:number;bytes:number}>=>{
  let stat:fs.Stats
  try{stat=await fs.promises.stat(current)}catch{directoryStatsCache.delete(current);return {files:0,bytes:0}}
  if(!stat.isDirectory()){directoryStatsCache.delete(current);return {files:0,bytes:0}}
  const cached=directoryStatsCache.get(current)
  if(cached&&cached.mtimeMs===stat.mtimeMs)return {files:cached.files,bytes:cached.bytes}
  let files=0,bytes=0,entries:fs.Dirent[]=[]
  try{entries=await fs.promises.readdir(current,{withFileTypes:true})}catch{directoryStatsCache.set(current,{mtimeMs:stat.mtimeMs,files:0,bytes:0});return {files:0,bytes:0}}
  for(const entry of entries){
   if(entry.isSymbolicLink())continue
   const full=path.join(current,entry.name)
   if(entry.isDirectory()){const child=await visit(full);files+=child.files;bytes+=child.bytes}
   else if(entry.isFile()){
    try{const info=await fs.promises.lstat(full);files++;bytes+=info.size}catch{/* Ignore transient files. */}
   }
   if(++processed%50===0)await yieldEventLoop()
  }
  const result={files,bytes}
  if(directoryStatsCache.size>20000)directoryStatsCache.clear()
  directoryStatsCache.set(current,{mtimeMs:stat.mtimeMs,...result})
  return result
 }
 return visit(root)
}
export function directFiles(args:Record<string,any>):DirectFilePage{
 validateApiArguments('direct.files',args)
 const employee=resolveTargetEmployee(args.employee);readable(employee)
 const query=(args.query??'').trim().toLocaleLowerCase(),kind=args.kind??'all',author=args.author??'all',sort=args.sort??'newest',offset=args.offset??0,limit=args.limit??100
 const files:DirectFileItem[]=[]
 for(const entry of state(employee).entries){
  const role=entryRole(entry)
  if(author==='you'&&role!=='user'||author==='employee'&&role!=='assistant')continue
  for(const att of entry.attachments){
   if(kind!=='all'&&att.kind!==kind)continue
   if(query&&!att.name.toLocaleLowerCase().includes(query)&&!att.mimeType.toLocaleLowerCase().includes(query))continue
   const attachmentId=attachmentHashId(att.path),available=sourceAvailable(entry,att.path)
   files.push({id:attachmentId,path:att.path,name:att.name,kind:att.kind,mimeType:att.mimeType,bytes:att.bytes,available,messageId:entry.id,sequence:entry.sequence,createdAt:entry.createdAt,author:entry.author,read:{command:att.kind==='image'?'workspace.image':'workspace.read',args:{employee,path:att.path}},download:{command:'conversation.download',args:{conversation:'employee:'+employee,entryId:entry.id,attachmentId}}})
  }
 }
 files.sort((a,b)=>sort==='name'?a.name.localeCompare(b.name)||(b.sequence-a.sequence):sort==='size'?(b.bytes-a.bytes)||(b.sequence-a.sequence)||a.name.localeCompare(b.name):(b.createdAt-a.createdAt)||(b.sequence-a.sequence)||a.name.localeCompare(b.name))
 const totalBytes=files.reduce((sum,item)=>sum+(item.available?item.bytes:0),0),page=files.slice(offset,offset+limit)
 return {employee,conversation:'employee:'+employee,storageLocation:'mac-local',workspaceDecoupled:true,files:page,total:files.length,totalBytes,nextOffset:offset+page.length<files.length?offset+page.length:null}
}
export function directSearch(args:Record<string,any>):DirectSearchPage{
 validateApiArguments('direct.search',args)
 const employee=resolveTargetEmployee(args.employee);readable(employee)
 const query=(args.query??'').trim().toLocaleLowerCase(),filter=args.filter??'all',author=args.author??'all',from=args.from as number|undefined,to=args.to as number|undefined,offset=args.offset??0,limit=args.limit??50
 if(from!==undefined&&to!==undefined&&from>to)throw Error('Choose a valid date range')
 const items:DirectSearchItem[]=[]
 for(const entry of state(employee).entries){
  if(isUnsentDirectEntry(entry))continue
  const role=entryRole(entry),links=messageLinks(entry.text)
  if(author==='you'&&role!=='user'||author==='employee'&&role!=='assistant')continue
  if(from!==undefined&&entry.createdAt<from||to!==undefined&&entry.createdAt>to)continue
  const hasMedia=entry.attachments.some(att=>att.kind==='image'||att.mimeType.startsWith('video/')),hasAudio=entry.attachments.some(att=>att.mimeType.startsWith('audio/')),hasFiles=entry.attachments.some(att=>att.kind==='file'),hasLinks=links.length>0
  if(filter==='media'&&!hasMedia||filter==='audio'&&!hasAudio||filter==='files'&&!hasFiles||filter==='links'&&!hasLinks)continue
  if(query&&![entry.text,...entry.attachments.map(att=>att.name),...links].join(' ').toLocaleLowerCase().includes(query))continue
  items.push({id:entry.id,sequence:entry.sequence,createdAt:entry.createdAt,author:entry.author,role,text:entry.text,attachments:entry.attachments,links,...(entry.reply?{reply:entry.reply}:{})})
 }
 items.sort((a,b)=>(b.createdAt-a.createdAt)||(b.sequence-a.sequence))
 const page=items.slice(offset,offset+limit)
 return {employee,conversation:'employee:'+employee,items:page,total:items.length,nextOffset:offset+page.length<items.length?offset+page.length:null}
}
export function directStorage(args:Record<string,any>):DirectStorageInfo{
 validateApiArguments('direct.storage',args)
 const employee=resolveTargetEmployee(args.employee);readable(employee)
 const value=state(employee),media=directoryStats(mediaDirectory(employee)),uploads=directoryStats(uploadsDirectory(employee)),ledger=file(employee),ledgerBytes=fs.existsSync(ledger)?fs.lstatSync(ledger).size:0
 const fileCount=value.entries.reduce((n,entry)=>n+entry.attachments.filter(att=>sourceAvailable(entry,att.path)).length,0)
 return {employee,conversation:'employee:'+employee,storageLocation:'mac-local',workspaceDecoupled:true,messageCount:value.entries.length,fileCount,mediaBytes:media.bytes,uploadStagingBytes:uploads.bytes,ledgerBytes,totalBytes:media.bytes+uploads.bytes+ledgerBytes,revision:value.revision}
}
async function countAvailableSourcesAsync(entries:Entry[]):Promise<number>{
 const localPaths:string[]=[]
 let remoteCount=0
 for(const entry of entries){
  for(const att of entry.attachments){
   const source=entry.sources?.[att.path]
   if(!source)continue
   if(source.remote)remoteCount++
   else localPaths.push(path.join(source.root,source.path))
  }
 }
 if(!localPaths.length)return remoteCount
 const checked=new Map<string,boolean>()
 const unique=[...new Set(localPaths)]
 for(let i=0;i<unique.length;i+=32){
  const batch=unique.slice(i,i+32)
  const results=await Promise.all(batch.map(p=>fs.promises.access(p).then(()=>true,()=>false)))
  for(let j=0;j<batch.length;j++)checked.set(batch[j],results[j])
 }
 let localCount=0
 for(const p of localPaths)if(checked.get(p))localCount++
 return remoteCount+localCount
}
/** Async twin of directStorage for callers that must never block the Core thread. */
export async function directStorageAsync(args:{employee:string}):Promise<DirectStorageInfo>{
 validateApiArguments('direct.storage',args)
 const employee=resolveTargetEmployee(args.employee);readable(employee)
 const value=state(employee),ledger=file(employee)
 const [media,uploads,ledgerStat,fileCount]=await Promise.all([directoryStatsAsync(mediaDirectory(employee)),directoryStatsAsync(uploadsDirectory(employee)),fs.promises.lstat(ledger).catch(()=>undefined),countAvailableSourcesAsync(value.entries)])
 const ledgerBytes=ledgerStat?.size??0
 return {employee,conversation:'employee:'+employee,storageLocation:'mac-local',workspaceDecoupled:true,messageCount:value.entries.length,fileCount,mediaBytes:media.bytes,uploadStagingBytes:uploads.bytes,ledgerBytes,totalBytes:media.bytes+uploads.bytes+ledgerBytes,revision:value.revision}
}
export function directClear(args:Record<string,any>):DirectClearResult{
 if(!isAppAdministrator())throw Error('Only the user or Secretary may clear private chat history')
 validateApiArguments('direct.clear',args)
 const employee=String(args.employee);readable(employee)
 const scope=(args.scope??'all') as 'all'|'files',value=state(employee)
 const mediaBefore=directoryStats(mediaDirectory(employee)),uploadsBefore=directoryStats(uploadsDirectory(employee)),ledger=file(employee),ledgerBefore=fs.existsSync(ledger)?fs.lstatSync(ledger).size:0
 const removedFiles=Math.max(mediaBefore.files+uploadsBefore.files,value.entries.reduce((n,entry)=>n+entry.attachments.length,0))
 fs.rmSync(mediaDirectory(employee),{recursive:true,force:true})
 fs.rmSync(uploadsDirectory(employee),{recursive:true,force:true})
 let removedMessages=0
 if(scope==='all'){
  removedMessages=value.entries.length
  value.entries=[];value.readSequence=0
  save(employee,value,'sync');cleared(employee)
 }else{
  const beforeCount=value.entries.length
  const next:Entry[]=[]
  for(const entry of value.entries){
   if(!entry.text.trim())continue
   if(entry.attachments.length||entry.sources){const cleaned:Entry={...entry,attachments:[]};delete cleaned.sources;next.push(cleaned)}
   else next.push(entry)
  }
  removedMessages=beforeCount-next.length
  value.entries=next
  if(removedFiles>0||removedMessages>0)save(employee,value,'sync')
 }
 const ledgerAfter=fs.existsSync(ledger)?fs.lstatSync(ledger).size:0
 return {cleared:true,employee,scope,removedMessages,removedFiles,freedBytes:mediaBefore.bytes+uploadsBefore.bytes+Math.max(0,ledgerBefore-ledgerAfter),workspaceUntouched:true}
}
