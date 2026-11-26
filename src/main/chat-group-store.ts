import {groupHasUnread} from '../shared/chat-groups'
import {removeIndexedConversation} from './message-index-client'
import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {dirname,join} from 'node:path'
import {APP_HOME} from '../shared/protocol'
import {
  atomicJson,
  atomicWriteSerializedJson,
  clearBackgroundSync,
  deepFreeze,
  invalidateCachedJsonFile,
  isKnownValidJsonVersion,
  markValidJsonVersion,
  readJson,
  readJsonImmutable,
  recordValidatedJsonWrite,
  registerFlushHook,
  scheduleBackgroundSync,
} from './atomic-file'
import {ReadCache,fileVersion} from './read-cache'
import type {ChatGroup,ChatMessage,ChatDelivery} from '../shared/chat-groups'
import type {PrincipalRef} from '../shared/management'

export const directory=join(APP_HOME,'chats');export const indexFile=join(directory,'groups.json')
export type ChatChangeKind='published'|'receipt'|'metadata'|'removed'|'restored'
let emitter:(id:string,editedMessageId?:string,messageId?:string,kind?:ChatChangeKind)=>void=()=>{}
export function setChatEmitter(handler:typeof emitter){emitter=handler}
export const emitChatChange=(id:string,editedMessageId?:string,messageId?:string,kind?:ChatChangeKind)=>emitter(id,editedMessageId,messageId,kind)
/** Shared user watermark, independent of employee delivery/work receipts. */
export function advanceGroupRead(id:string,sequence:number,topicId?:string,exactIds?:string[]){
 const store=catalog(),group=store.groups.find(group=>group.id===id);if(!group)return undefined
 if(exactIds){const idx=chatMessageIndex(id),seen=new Set(group.readMessageIds??[]);for(const messageId of exactIds){const message=idx.byId.get(messageId);if(message&&message.author.kind==='agent'&&!message.bot?.delivery)seen.add(message.id)};group.readMessageIds=[...seen];reconcileGroupUnread(group,idx.messages as ChatMessage[])}
 else if(topicId){group.topicRead??={};if((group.topicRead[topicId]??0)>=sequence)return group.readSequence;group.topicRead[topicId]=sequence;if(!groupHasUnread(group))group.readSequence=Math.max(group.readSequence,group.lastIncomingSequence)}else{if(group.readSequence>=sequence)return group.readSequence;group.readSequence=sequence}
 group.revision++;group.updatedAt=Date.now();atomicJson(indexFile,store,true,'background');emitChatChange(id)
 return group.readSequence
}
/** Removing a message dismisses its unread marker without changing any employee delivery receipt. */
export function reconcileGroupUnread(group:ChatGroup,all:readonly ChatMessage[]){
 const seen=new Set(group.readMessageIds??[]),incoming:Record<string,number>={general:0};let first=Infinity
 for(const message of all){const topic=message.topicId??'general';if(message.author.kind!=='agent'||message.bot?.delivery||message.deletedAt||message.sequence<=Math.max(group.readSequence,group.topicRead?.[topic]??0)||seen.has(message.id))continue;incoming[topic]=Math.max(incoming[topic]??0,message.sequence);first=Math.min(first,message.sequence)}
 group.topicIncoming=incoming;group.readSequence=Math.max(group.readSequence,first===Infinity?group.lastIncomingSequence:first-1)
 group.readMessageIds=all.filter(message=>seen.has(message.id)&&message.sequence>Math.max(group.readSequence,group.topicRead?.[message.topicId??'general']??0)).map(message=>message.id)
}
export type StoredChatGroup=ChatGroup&{creation?:{caller:PrincipalRef;key:string;fingerprint:string}}
export type Catalog={version:1;groups:StoredChatGroup[]}
const emptyCatalog=():Catalog=>({version:1,groups:[]})
const isGroupCatalog=(value:unknown):boolean=>!!value&&typeof value==='object'&&(value as Catalog).version===1&&Array.isArray((value as Catalog).groups)&&(value as Catalog).groups.every(group=>!!group&&typeof group.id==='string'&&/^cg_[a-f0-9-]{36}$/.test(group.id)&&typeof group.name==='string'&&Array.isArray(group.memberIds)&&group.memberIds.every(id=>typeof id==='string')&&(group.ownerId===undefined||group.ownerId===null||typeof group.ownerId==='string')&&(group.adminIds===undefined||Array.isArray(group.adminIds)&&group.adminIds.every(id=>typeof id==='string'))&&(group.silent===undefined||typeof group.silent==='boolean')&&Number.isSafeInteger(group.revision)&&Number.isSafeInteger(group.readSequence)&&Number.isSafeInteger(group.lastIncomingSequence)&&(group.mutes===undefined||!!group.mutes&&typeof group.mutes==='object'&&!Array.isArray(group.mutes)&&Object.values(group.mutes).every(until=>until===null||Number.isSafeInteger(until)&&until>0)))
export const catalog=()=>readJson<Catalog>(indexFile,emptyCatalog,isGroupCatalog)
export const catalogReadOnly=()=>readJsonImmutable<Catalog>(indexFile,emptyCatalog,isGroupCatalog)
const idString=(value:unknown,label:string)=>{if(typeof value!=='string'||!value.trim()||value!==value.trim())throw Error('Provide a valid '+label);return value}
export const groupId=(value:unknown)=>{const id=idString(value,'group ID');if(!/^cg_[a-f0-9-]{36}$/.test(id))throw Error('Invalid chat group ID');return id}
export const historyFile=(id:string)=>join(directory,groupId(id)+'.json')
const emptyMessages=():ChatMessage[]=>[]
const isChatMessageList=(value:unknown):boolean=>Array.isArray(value)&&value.every(message=>message&&typeof message.id==='string'&&Number.isSafeInteger(message.sequence)&&message.sequence>0&&typeof message.text==='string'&&(message.broadcast===undefined||message.broadcast===true)&&(message.editRevision===undefined||Number.isSafeInteger(message.editRevision)&&message.editRevision>=0)&&(message.editedAt===undefined||Number.isSafeInteger(message.editedAt)&&message.editedAt>=0)&&['operator','agent'].includes(message.author?.kind)&&(message.author.kind!=='agent'||typeof message.author.employeeId==='string')&&Array.isArray(message.mentions)&&Array.isArray(message.deliveries)&&message.deliveries.every((delivery:ChatDelivery)=>delivery&&typeof delivery.employeeId==='string'&&(delivery.mode===undefined||delivery.mode==='work'||delivery.mode==='awareness')&&['pending','routing','queued','running','completed','failed','interrupted'].includes(delivery.status)))

const chatMessageJsonCache=new WeakMap<object,string>()
function serializeChatMessage(msg:ChatMessage):string{
 let hit=chatMessageJsonCache.get(msg)
 if(hit!==undefined)return hit
 hit=JSON.stringify(msg)
 chatMessageJsonCache.set(msg,hit)
 return hit
}
function serializeChatMessageArray(list:readonly ChatMessage[]):string{
 if(!list.length)return '[]\n'
 const parts=new Array<string>(list.length)
 for(let i=0;i<list.length;i++)parts[i]=serializeChatMessage(list[i])
 return '['+parts.join(',')+']\n'
}

type GroupMessagesRecord={
 list:readonly ChatMessage[]
 dirty:boolean
 diskVer:string
 memRevision:number
 generation:number
}

const groupMessagesRecords=new Map<string,GroupMessagesRecord>()
const groupGenerations=new Map<string,number>()
const lastDeletedGroupGen=new Map<string,number>()
const lastCancelledGroupGen=new Map<string,number>()
const pendingGroupTimers=new Map<string,ReturnType<typeof setTimeout>>()
const inFlightWrites=new Map<string,Promise<void>>()
const messageIndexCache=new ReadCache<ChatMessageIndex>(64,64*1024*1024)
let nextGroupMemRevision=0

function bumpGroupGeneration(gid:string):number{
 const next=(groupGenerations.get(gid)??0)+1
 groupGenerations.set(gid,next)
 return next
}
function currentGroupGeneration(gid:string):number{
 return groupGenerations.get(gid)??0
}
function isGroupDeleted(gid:string):boolean{
 const delGen=lastDeletedGroupGen.get(gid)
 return delGen!==undefined&&delGen===currentGroupGeneration(gid)
}
function isGroupCancelled(gid:string):boolean{
 const cancelGen=lastCancelledGroupGen.get(gid)
 return cancelGen!==undefined&&cancelGen===currentGroupGeneration(gid)
}
function isGroupCancelledOrDeleted(gid:string):boolean{
 return isGroupDeleted(gid)||isGroupCancelled(gid)
}
function wasGroupDeletedSince(gid:string,gen:number):boolean{
 return (lastDeletedGroupGen.get(gid)??0)>gen
}
function cancelGroupTimer(gid:string):void{
 const timer=pendingGroupTimers.get(gid)
 if(timer){clearTimeout(timer);pendingGroupTimers.delete(gid)}
}
function pruneCleanGroupRecords():void{
 if(groupMessagesRecords.size<=64)return
 for(const [gid,rec] of groupMessagesRecords){
  if(groupMessagesRecords.size<=48)break
  if(rec.dirty||pendingGroupTimers.has(gid)||inFlightWrites.has(gid))continue
  groupMessagesRecords.delete(gid)
 }
}

/**
 * Cancel pending coalesced group persistence, evict in-memory state, advance
 * generation, and mark this groupId cancelled so in-flight writes never commit.
 */
export function cancelGroupPersist(id:string):number{
 const gid=groupId(id)
 cancelGroupTimer(gid)
 const file=historyFile(gid)
 clearBackgroundSync(file)
 groupMessagesRecords.delete(gid)
 messageIndexCache.delete(gid)
 const gen=bumpGroupGeneration(gid)
 lastCancelledGroupGen.set(gid,gen)
 return gen
}

/**
 * Cancel pending/in-flight persistence, advance generation, mark tombstone,
 * and safely remove the group's history file (and `.previous` backup) from disk
 * with post-flight anti-zombie cleanup.
 */
export function deleteGroupFileSafe(id:string):void{
 const gid=groupId(id)
 void removeIndexedConversation('group:'+gid)
 cancelGroupTimer(gid)
 const file=historyFile(gid)
 const old=`${file}.previous`
 invalidateCachedJsonFile(file)
 groupMessagesRecords.delete(gid)
 messageIndexCache.delete(gid)
 const gen=bumpGroupGeneration(gid)
 lastDeletedGroupGen.set(gid,gen)
 lastCancelledGroupGen.set(gid,gen)
 fs.rmSync(file,{force:true})
 fs.rmSync(old,{force:true})
 const inflight=inFlightWrites.get(gid)
 if(inflight){
  const cleanup=inflight
   .catch(()=>{})
   .then(async()=>{
    if(isGroupDeleted(gid)){
     invalidateCachedJsonFile(file)
     await fs.promises.rm(file,{force:true}).catch(()=>{})
     await fs.promises.rm(old,{force:true}).catch(()=>{})
    }
   })
   .finally(()=>{
    if(inFlightWrites.get(gid)===cleanup)inFlightWrites.delete(gid)
   })
  inFlightWrites.set(gid,cleanup)
 }
}

/**
 * Clear deletion/cancellation tombstones, advance generation so any prior
 * in-flight async writes are invalidated, and evict stale in-memory caches.
 */
export function reviveGroupCache(id:string):number{
 const gid=groupId(id)
 cancelGroupTimer(gid)
 const file=historyFile(gid)
 invalidateCachedJsonFile(file)
 groupMessagesRecords.delete(gid)
 messageIndexCache.delete(gid)
 lastDeletedGroupGen.delete(gid)
 lastCancelledGroupGen.delete(gid)
 const gen=bumpGroupGeneration(gid)
 void removeIndexedConversation('group:'+gid)
 return gen
}

/**
 * Revive a group's history after trash restoration or explicit disk import,
 * clearing tombstones, bumping generation, and immediately reloading disk state.
 */
export function restoreGroupFileFromDisk(id:string):readonly ChatMessage[]{
 const gid=groupId(id)
 const gen=reviveGroupCache(gid)
 const file=historyFile(gid)
 const curVer=fileVersion(file)
 const loaded=readJsonImmutable<ChatMessage[]>(file,emptyMessages,isChatMessageList)
 if(curVer!=='missing'){
  for(let i=0;i<loaded.length;i++)serializeChatMessage(loaded[i])
  groupMessagesRecords.set(gid,{
   list:loaded,
   dirty:false,
   diskVer:curVer,
   memRevision:++nextGroupMemRevision,
   generation:gen,
  })
  pruneCleanGroupRecords()
 }
 emitChatChange(gid,undefined,undefined,'restored')
 return loaded
}

/** Freeze only newly added/replaced ChatMessage objects; already-frozen items short-circuit in O(1). */
function freezeDeltaMessageArray(list:readonly ChatMessage[]):readonly ChatMessage[]{
 if(Object.isFrozen(list)){
  let allFrozen=true
  for(let i=0;i<list.length;i++){if(!Object.isFrozen(list[i])){allFrozen=false;break}}
  if(allFrozen)return list
 }
 const copy=list.slice()
 for(let i=0;i<copy.length;i++){
  const item=copy[i]
  if(!Object.isFrozen(item))deepFreeze(item)
 }
 return Object.freeze(copy)
}

function writeGroupMessagesSync(gid:string,frozenList:readonly ChatMessage[]):void{
 cancelGroupTimer(gid)
 const gen=bumpGroupGeneration(gid)
 lastDeletedGroupGen.delete(gid)
 lastCancelledGroupGen.delete(gid)
 const file=historyFile(gid)
 const contents=serializeChatMessageArray(frozenList)
 const newVer=atomicWriteSerializedJson(file,contents,true,'background',frozenList)
 groupMessagesRecords.delete(gid)
 groupMessagesRecords.set(gid,{
  list:frozenList,
  dirty:false,
  diskVer:newVer,
  memRevision:++nextGroupMemRevision,
  generation:gen,
 })
 pruneCleanGroupRecords()
}

async function runSingleAsyncGroupWritePass(gid:string):Promise<boolean>{
 if(isGroupCancelledOrDeleted(gid))return false
 const rec=groupMessagesRecords.get(gid)
 if(!rec||!rec.dirty)return false
 const targetList=rec.list
 const targetRev=rec.memRevision
 const gen=rec.generation
 if(gen!==currentGroupGeneration(gid)||isGroupCancelledOrDeleted(gid)){
  return !isGroupCancelledOrDeleted(gid)&&Boolean(groupMessagesRecords.get(gid)?.dirty)&&!pendingGroupTimers.has(gid)
 }
 const file=historyFile(gid)
 fs.mkdirSync(dirname(file),{recursive:true,mode:0o700})
 const contents=serializeChatMessageArray(targetList)
 const temp=`${file}.${randomUUID()}.tmp`
 const old=`${file}.previous`
 const oldTemp=`${old}.${randomUUID()}.tmp`
 let backedUpPrevious=false
 try{
  if(fs.existsSync(file)&&fs.lstatSync(file).isSymbolicLink())throw Error('Refusing a state-file symlink')
  // Pre-writeFile generation & deletion check
  if(gen!==currentGroupGeneration(gid)||isGroupCancelledOrDeleted(gid)){
   return !isGroupCancelledOrDeleted(gid)&&Boolean(groupMessagesRecords.get(gid)?.dirty)&&!pendingGroupTimers.has(gid)
  }
  await fs.promises.writeFile(temp,contents,{encoding:'utf8',mode:0o600,flag:'wx'})
  // Post-writeFile generation & deletion check
  if(gen!==currentGroupGeneration(gid)||isGroupCancelledOrDeleted(gid)){
   return !isGroupCancelledOrDeleted(gid)&&Boolean(groupMessagesRecords.get(gid)?.dirty)&&!pendingGroupTimers.has(gid)
  }
  const existedBeforeRename=fs.existsSync(file)
  if(existedBeforeRename){
   const oldVer=fileVersion(file)
   let validPrev=isKnownValidJsonVersion(file,oldVer)
   if(!validPrev&&oldVer!=='missing'){
    try{const cur=await fs.promises.readFile(file,'utf8');JSON.parse(cur);markValidJsonVersion(file,oldVer);validPrev=true}catch{validPrev=false}
   }
   if(gen!==currentGroupGeneration(gid)||isGroupCancelledOrDeleted(gid)){
    return !isGroupCancelledOrDeleted(gid)&&Boolean(groupMessagesRecords.get(gid)?.dirty)&&!pendingGroupTimers.has(gid)
   }
   if(validPrev){
    try{await fs.promises.link(file,oldTemp)}catch{await fs.promises.copyFile(file,oldTemp,fs.constants.COPYFILE_EXCL)}
    if(gen!==currentGroupGeneration(gid)||isGroupCancelledOrDeleted(gid)){
     if(isGroupDeleted(gid))await fs.promises.rm(old,{force:true}).catch(()=>{})
     return !isGroupCancelledOrDeleted(gid)&&Boolean(groupMessagesRecords.get(gid)?.dirty)&&!pendingGroupTimers.has(gid)
    }
    await fs.promises.rename(oldTemp,old)
    backedUpPrevious=true
    if(isGroupDeleted(gid)){
     invalidateCachedJsonFile(file)
     await fs.promises.rm(file,{force:true}).catch(()=>{})
     await fs.promises.rm(old,{force:true}).catch(()=>{})
     return false
    }
   }
  }
  // Pre-rename generation & deletion check
  if(gen!==currentGroupGeneration(gid)||isGroupCancelledOrDeleted(gid)){
   return !isGroupCancelledOrDeleted(gid)&&Boolean(groupMessagesRecords.get(gid)?.dirty)&&!pendingGroupTimers.has(gid)
  }
  await fs.promises.rename(temp,file)
  // Post-rename generation & deletion re-verification (100% anti-zombie guard)
  if(isGroupDeleted(gid)||(isGroupCancelled(gid)&&!existedBeforeRename)){
   invalidateCachedJsonFile(file)
   await fs.promises.rm(file,{force:true}).catch(()=>{})
   await fs.promises.rm(old,{force:true}).catch(()=>{})
   return false
  }
  if(isGroupCancelled(gid)){
   invalidateCachedJsonFile(file)
   if(backedUpPrevious){
    await fs.promises.rename(old,file).catch(()=>{})
   }
   return false
  }
  if(gen!==currentGroupGeneration(gid)){
   const latestAfterRace=groupMessagesRecords.get(gid)
   if(wasGroupDeletedSince(gid,gen)&&(!latestAfterRace||latestAfterRace.dirty)){
    invalidateCachedJsonFile(file)
    await fs.promises.rm(file,{force:true}).catch(()=>{})
    await fs.promises.rm(old,{force:true}).catch(()=>{})
   }
   if(latestAfterRace){
    if(latestAfterRace.dirty){
     return !pendingGroupTimers.has(gid)
    }
    if(fileVersion(file)!==latestAfterRace.diskVer){
     latestAfterRace.dirty=true
     return true
    }
   }
   return false
  }
  scheduleBackgroundSync(file)
  const newVer=fileVersion(file)
  recordValidatedJsonWrite(file,newVer,contents,targetList)
  const latest=groupMessagesRecords.get(gid)
  if(latest&&currentGroupGeneration(gid)===gen&&!isGroupCancelledOrDeleted(gid)){
   latest.diskVer=newVer
   if(latest.memRevision===targetRev&&latest.list===targetList){
    latest.dirty=false
   }else if(latest.dirty&&!pendingGroupTimers.has(gid)){
    return true
   }
  }
  return false
 }catch(error){
  console.error('[Group history async save]',gid,(error as Error).message)
  return false
 }finally{
  await fs.promises.rm(temp,{force:true}).catch(()=>{})
  await fs.promises.rm(oldTemp,{force:true}).catch(()=>{})
 }
}

async function performAsyncGroupWrite(gid:string):Promise<void>{
 while(await runSingleAsyncGroupWritePass(gid)){}
}

function enqueueAsyncGroupWrite(gid:string):Promise<void>{
 const prior=inFlightWrites.get(gid)??Promise.resolve()
 const run=prior
  .catch(()=>{})
  .then(()=>performAsyncGroupWrite(gid))
  .finally(()=>{if(inFlightWrites.get(gid)===run)inFlightWrites.delete(gid)})
 inFlightWrites.set(gid,run)
 return run
}

const pendingImmediateBatches=new Map<string,Promise<void>>()

function scheduleGroupWriteTimer(gid:string,delayMs=16):void{
 if(pendingGroupTimers.has(gid))return
 const timer=setTimeout(()=>{
  pendingGroupTimers.delete(gid)
  enqueueAsyncGroupWrite(gid)
 },delayMs)
 timer.unref?.()
 pendingGroupTimers.set(gid,timer)
}

function stageDirtyGroupRecord(gid:string,frozen:readonly ChatMessage[]):void{
 const gen=bumpGroupGeneration(gid)
 const prev=groupMessagesRecords.get(gid)
 groupMessagesRecords.delete(gid)
 groupMessagesRecords.set(gid,{
  list:frozen,
  dirty:true,
  diskVer:prev?.diskVer??'missing',
  memRevision:++nextGroupMemRevision,
  generation:gen,
 })
 pruneCleanGroupRecords()
}

export function saveChatMessages(id:string,list:readonly ChatMessage[],mode:'sync'|'coalesced'='coalesced'):void{
 const gid=groupId(id)
 const frozen=freezeDeltaMessageArray(list)
 if(mode==='sync'){
  writeGroupMessagesSync(gid,frozen)
  return
 }
 stageDirtyGroupRecord(gid,frozen)
 scheduleGroupWriteTimer(gid,16)
}

/**
 * Update authoritative in-memory group state in O(1), coalesce same-tick bursts,
 * and persist atomically via non-blocking async writeFile + rename off the main thread.
 */
export function saveChatMessagesAsync(id:string,list:readonly ChatMessage[]):Promise<void>{
 const gid=groupId(id)
 const frozen=freezeDeltaMessageArray(list)
 stageDirtyGroupRecord(gid,frozen)
 cancelGroupTimer(gid)
 const existing=pendingImmediateBatches.get(gid)
 if(existing)return existing
 const batch=new Promise<void>(resolve=>{
  const h=setImmediate(()=>{
   pendingImmediateBatches.delete(gid)
   if(isGroupCancelledOrDeleted(gid)||!groupMessagesRecords.get(gid)?.dirty){
    resolve()
    return
   }
   enqueueAsyncGroupWrite(gid).then(()=>resolve(),()=>resolve())
  })
  h.unref?.()
 })
 pendingImmediateBatches.set(gid,batch)
 return batch
}

/** Flush timer-buffered group messages synchronously only when no async write is currently in flight. */
export function flushGroupIfNotInFlight(id:string):void{
 const gid=groupId(id)
 if(inFlightWrites.has(gid)||isGroupCancelledOrDeleted(gid))return
 cancelGroupTimer(gid)
 const rec=groupMessagesRecords.get(gid)
 if(rec?.dirty)writeGroupMessagesSync(gid,rec.list)
}

export function flushChatMessagesSync(targetId?:string):void{
 if(targetId){
  const gid=groupId(targetId)
  cancelGroupTimer(gid)
  if(isGroupCancelledOrDeleted(gid))return
  const rec=groupMessagesRecords.get(gid)
  if(rec?.dirty)writeGroupMessagesSync(gid,rec.list)
  return
 }
 for(const gid of [...pendingGroupTimers.keys()])cancelGroupTimer(gid)
 for(const [gid,rec] of [...groupMessagesRecords.entries()]){
  if(rec.dirty&&!isGroupCancelledOrDeleted(gid))writeGroupMessagesSync(gid,rec.list)
 }
}

/** Immediately fire all pending group timers and await all inFlightWrites to complete on disk. */
export async function flushAllPendingChatGroups():Promise<void>{
 while(true){
  for(const gid of [...pendingGroupTimers.keys()]){
   cancelGroupTimer(gid)
   if(!isGroupCancelledOrDeleted(gid)&&groupMessagesRecords.get(gid)?.dirty){
    enqueueAsyncGroupWrite(gid)
   }
  }
  for(const [gid,rec] of [...groupMessagesRecords.entries()]){
   if(rec.dirty&&!isGroupCancelledOrDeleted(gid)&&!inFlightWrites.has(gid)){
    enqueueAsyncGroupWrite(gid)
   }
  }
  if(inFlightWrites.size===0&&pendingGroupTimers.size===0)break
  await Promise.allSettled([...inFlightWrites.values()])
 }
}

export const flushChatGroups=flushAllPendingChatGroups

registerFlushHook(()=>flushChatMessagesSync())

function readAuthoritativeGroupMessages(id:string):{list:readonly ChatMessage[];version:string}{
 const gid=groupId(id),file=historyFile(gid)
 if(isGroupDeleted(gid)){
  if(inFlightWrites.has(gid))return {list:emptyMessages(),version:'missing'}
  if(fileVersion(file)==='missing')return {list:emptyMessages(),version:'missing'}
  reviveGroupCache(gid)
 }else if(isGroupCancelled(gid)&&!inFlightWrites.has(gid)){
  if(catalogReadOnly().groups.some(group=>group.id===gid)){
   lastCancelledGroupGen.delete(gid)
   bumpGroupGeneration(gid)
  }
 }
 const cached=groupMessagesRecords.get(gid)
 if(cached){
  if(cached.dirty)return {list:cached.list,version:`mem:${gid}:${cached.memRevision}`}
  const curVer=fileVersion(file)
  if(curVer===cached.diskVer)return {list:cached.list,version:curVer}
  groupMessagesRecords.delete(gid)
 }
 const curVer=fileVersion(file)
 const loaded=readJsonImmutable<ChatMessage[]>(file,emptyMessages,isChatMessageList)
 if(curVer!=='missing'&&!isGroupCancelledOrDeleted(gid)){
  for(let i=0;i<loaded.length;i++)serializeChatMessage(loaded[i])
  groupMessagesRecords.set(gid,{
   list:loaded,
   dirty:false,
   diskVer:curVer,
   memRevision:++nextGroupMemRevision,
   generation:currentGroupGeneration(gid),
  })
  pruneCleanGroupRecords()
 }
 return {list:loaded,version:curVer}
}

export function chatHistoryVersion(id:string):string{
 return readAuthoritativeGroupMessages(id).version
}

export const messages=(id:string)=>structuredClone(readAuthoritativeGroupMessages(id).list) as ChatMessage[]
export const messagesReadOnly=(id:string)=>readAuthoritativeGroupMessages(id).list as ChatMessage[]

export type ChatMessageIndex={
 readonly version:string
 readonly messages:readonly ChatMessage[]
 readonly byId:ReadonlyMap<string,ChatMessage>
 readonly indexById:ReadonlyMap<string,number>
 readonly byTopic:ReadonlyMap<string,readonly ChatMessage[]>
 readonly topicIndexById:ReadonlyMap<string,number>
 readonly replyCounts:ReadonlyMap<string,number>
 readonly monotonicSequences:boolean
}
function buildChatMessageIndex(version:string,list:readonly ChatMessage[]):ChatMessageIndex{
 const byId=new Map<string,ChatMessage>(),indexById=new Map<string,number>(),byTopic=new Map<string,ChatMessage[]>(),topicIndexById=new Map<string,number>()
 let monotonicSequences=true,prevSeq=-1,hasReply=false
 for(let i=0;i<list.length;i++){
  const m=list[i]
  if(m.sequence<=prevSeq)monotonicSequences=false
  prevSeq=m.sequence
  if(m.replyTo&&!m.deletedAt)hasReply=true
  byId.set(m.id,m)
  indexById.set(m.id,i)
  const topic=m.topicId??'general'
  let bucket=byTopic.get(topic)
  if(!bucket){bucket=[];byTopic.set(topic,bucket)}
  topicIndexById.set(m.id,bucket.length)
  bucket.push(m)
 }
 const replyCounts=new Map<string,number>()
 if(hasReply){
  const rootCache=new Map<string,string>()
  const resolveRoot=(node:ChatMessage):string=>{
   const hit=rootCache.get(node.id)
   if(hit!==undefined)return hit
   let cur=node
   const chain:string[]=[]
   while(cur.replyTo){
    const parent=byId.get(cur.replyTo)
    if(!parent||parent.sequence>=cur.sequence)break
    const parentHit=rootCache.get(parent.id)
    if(parentHit!==undefined){
     chain.push(cur.id)
     for(const id of chain)rootCache.set(id,parentHit)
     return parentHit
    }
    chain.push(cur.id)
    cur=parent
   }
   const rootId=cur.id
   rootCache.set(rootId,rootId)
   for(const id of chain)rootCache.set(id,rootId)
   return rootId
  }
  for(let i=0;i<list.length;i++){
   const m=list[i]
   if(!m.replyTo||m.deletedAt)continue
   const parent=byId.get(m.replyTo)
   if(!parent)continue
   const rootId=resolveRoot(parent)
   replyCounts.set(rootId,(replyCounts.get(rootId)??0)+1)
  }
 }
 return {version,messages:list,byId,indexById,byTopic,topicIndexById,replyCounts,monotonicSequences}
}
export function chatMessageIndex(id:string):ChatMessageIndex{
 const gid=groupId(id)
 const {list,version}=readAuthoritativeGroupMessages(gid)
 return messageIndexCache.get(
  gid,
  version,
  ()=>buildChatMessageIndex(version,list),
  entry=>Math.max(256,entry.messages.length*256),
 )
}
/** Count consecutive Agent-authored ancestors along a replyTo chain to bound Bot-to-Bot seminar relays. */
export function computeAgentRelayDepth(byId:ReadonlyMap<string,ChatMessage>,replyTo?:string,crossReply?:unknown):number{
 if(!replyTo||crossReply)return 0
 let depth=0,cursor:string|undefined=replyTo
 const seen=new Set<string>()
 while(cursor&&!seen.has(cursor)){
  seen.add(cursor)
  const parent=byId.get(cursor)
  if(!parent||parent.author.kind!=='agent')break
  depth++
  cursor=parent.replyTo
 }
 return depth
}
/**
 * Unified Bot-to-Bot seminar relay depth combining replyTo ancestor chain AND
 * trailing Agent work/relay turns since the most recent human (operator) message
 * in the same topic. Closes both omitted-replyTo and star-reply-to-human loop bypasses.
 */
export function effectiveAgentRelayDepth(
 idx:ChatMessageIndex,
 topicId?:string,
 replyTo?:string,
 crossReply?:unknown,
 beforeSequence?:number,
):number{
 const replyChainDepth=computeAgentRelayDepth(idx.byId,replyTo,crossReply)
 const resolvedTopic=(topicId??(replyTo&&!crossReply?idx.byId.get(replyTo)?.topicId:undefined))??'general'
 const bucket=idx.byTopic.get(resolvedTopic)??[]
 let trailingAgentTurns=0
 for(let i=bucket.length-1;i>=0;i--){
  const m=bucket[i]
  if(beforeSequence!==undefined&&m.sequence>=beforeSequence)continue
  if(m.deletedAt||m.notice)continue
  if(m.author.kind==='operator')break
  if(m.author.kind==='agent'&&(m.deliveries.some(d=>d.mode==='work')||m.mentions.length>0)){
   trailingAgentTurns++
  }
 }
 return Math.max(replyChainDepth,trailingAgentTurns)
}
