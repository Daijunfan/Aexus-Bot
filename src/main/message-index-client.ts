import fs from 'node:fs'
import path from 'node:path'
import {Worker} from 'node:worker_threads'
import {APP_HOME} from '../shared/core-paths'
import {applicationRoot} from './resources'
import type {MessageSource,searchMessageIndex,galleryMessageIndex} from './message-index'
import type {MessagePreferences} from '../shared/messenger'
export type IndexKind='search'|'gallery'
export type IndexOptions<K extends IndexKind>=K extends 'search'?Parameters<typeof searchMessageIndex>[0]:Parameters<typeof galleryMessageIndex>[0]
export type IndexResult<K extends IndexKind>=K extends 'search'?ReturnType<typeof searchMessageIndex>:ReturnType<typeof galleryMessageIndex>
const DRAIN_TIMEOUT_MS=5000
const CLOSE_ACK_TIMEOUT_MS=3000
let worker:Worker|undefined,sequence=0,lifecycleGen=0,closing:Promise<void>|undefined,terminatingWorker:Worker|undefined
const active=new Set<Promise<unknown>>()
let queryTail:Promise<unknown>=Promise.resolve()
const pending=new Map<number,{resolve:(value:any)=>void;reject:(error:Error)=>void}>()
function current(){
 if(worker)return worker
 const next=new Worker(path.join(applicationRoot(),'out/main/message-index-worker.js'));worker=next
 const fail=(error:Error)=>{if(worker!==next)return;worker=undefined;for(const req of pending.values())req.reject(error);pending.clear()}
 next.on('error',fail)
 next.on('exit',code=>{
  if(worker!==next)return
  worker=undefined
  if(!pending.size)return
  const err=terminatingWorker===next?Error('Message index worker closed'):Error('Message index worker stopped ('+code+')')
  for(const req of pending.values())req.reject(err)
  pending.clear()
 })
 next.on('message',({id,result,error})=>{const req=pending.get(id);if(!req)return;pending.delete(id);if(!pending.size)next.unref();error?req.reject(Error(error)):req.resolve(result)})
 next.unref();return next
}
function request<T=unknown>(operation:string,args:Record<string,unknown>={},expectedGen=lifecycleGen):Promise<T>{
 if(operation!=='close'&&expectedGen!==lifecycleGen)return Promise.reject(Error('Message index is closing'))
 const target=current(),id=++sequence;target.ref()
 return new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});try{target.postMessage({id,operation,args})}catch(error){pending.delete(id);if(!pending.size)target.unref();reject(error)}})
}
function trackActive<T>(promise:Promise<T>):Promise<T>{
 active.add(promise)
 void promise.finally(()=>active.delete(promise)).catch(()=>{})
 return promise
}
/** Source reads and authorization stay in Core; expensive indexing runs off its event loop. */
export function queryMessageIndex<K extends IndexKind>(kind:K,sources:MessageSource[],preferences:Record<string,MessagePreferences>,options:IndexOptions<K>):Promise<IndexResult<K>>{
 if(closing)return Promise.reject(Error('Message index is closing'))
 const gen=lifecycleGen
 // Keep a caller's projection and query together. An operator and an employee
 // can legitimately have different rows under the same conversation ID.
 const query=queryTail.then(async()=>{
  const ids=sources.map(source=>source.id),versions=await request<Record<string,string>>('versions',{ids},gen)
  for(const source of sources)if(versions[source.id]!==source.version)await request('sync',{id:source.id,version:source.version,rows:source.read()},gen)
  return request<IndexResult<K>>(kind,{ids,preferences,options},gen)
 })
 queryTail=query.catch(()=>{})
 return trackActive(query)
}
export function removeIndexedConversation(id:string):Promise<void>{
 if(closing||!worker&&!fs.existsSync(path.join(APP_HOME,'cache/message-index.sqlite')))return Promise.resolve()
 const gen=lifecycleGen
 const removal=request<void>('remove',{id},gen).catch(error=>{
  if(!closing&&gen===lifecycleGen)console.error('[Message index invalidation]',(error as Error).message)
 })
 return trackActive(removal)
}
export function closeMessageIndex():Promise<void>{
 return closing??=(async()=>{
  const deadline=Date.now()+DRAIN_TIMEOUT_MS
  while(active.size>0){
   const waitMs=deadline-Date.now()
   if(waitMs<=0)break
   const batch=[...active]
   let drainTimer:NodeJS.Timeout|undefined
   await Promise.race([
    Promise.allSettled(batch),
    new Promise<void>(resolve=>{drainTimer=setTimeout(resolve,waitMs);drainTimer.unref?.()}),
   ]).finally(()=>clearTimeout(drainTimer))
   if(Date.now()>=deadline)break
  }
  lifecycleGen+=1
  if(!worker)return
  const target=worker;let timer:NodeJS.Timeout|undefined
  await Promise.race([
   request('close').catch(()=>{}),
   new Promise<void>(resolve=>{timer=setTimeout(resolve,CLOSE_ACK_TIMEOUT_MS);timer.unref?.()}),
  ]).finally(()=>clearTimeout(timer))
  terminatingWorker=target
  try{
   await target.terminate()
  }finally{
   if(terminatingWorker===target)terminatingWorker=undefined
  }
  if(worker===target){
   worker=undefined
   for(const req of pending.values())req.reject(Error('Message index worker closed'))
   pending.clear()
  }
 })().finally(()=>{closing=undefined})
}
