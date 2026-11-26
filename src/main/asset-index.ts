import {applicationRoot} from './resources'
import fs from 'node:fs'
import path from 'node:path'
import {Worker} from 'node:worker_threads'
import {APP_HOME} from '../shared/core-paths'
import type {AssetMount} from './assets'
import type {AssetNode,AssetPage} from '../shared/asset-schema'
import type {FileLocation} from '../shared/transfers'

let worker:Worker|undefined,sequence=0,signature='',preparedAt=0,pending=false,epoch=0,remotePending=0
let remoteErrors:string[]=[]
const failedRemoteAt=new Map<string,number>()
const REMOTE_FAILURE_COOLDOWN_MS=5*60*1000
const replies=new Map<number,{resolve:(value:any)=>void;reject:(error:Error)=>void}>()
function resetWorker(reason:Error){for(const reply of replies.values())reply.reject(reason);replies.clear();worker=undefined;signature='';preparedAt=0;pending=false}
function request(operation:string,args:any):Promise<any>{
 if(!worker){const directory=path.join(APP_HOME,'cache');fs.mkdirSync(directory,{recursive:true});const current=new Worker(path.join(applicationRoot(),'out/main/asset-index-worker.js'),{workerData:{file:path.join(directory,'asset-index.sqlite')}});worker=current;current.unref();current.on('message',message=>{if(message.event==='complete'){pending=false;return}const reply=replies.get(message.id);if(reply){replies.delete(message.id);message.error?reply.reject(Error(message.error)):reply.resolve(message.result)}});current.on('error',error=>{if(worker===current)resetWorker(error)});current.on('exit',code=>{if(worker===current)resetWorker(Error(`Asset index worker exited (${code})`))})}
 return new Promise((resolve,reject)=>{const id=++sequence;replies.set(id,{resolve,reject});worker!.postMessage({id,operation,args})})
}
export const assetIndex={
 invalidate(){preparedAt=0},
 async prepare(roots:AssetMount[],inventory?: (ref:FileLocation,args:any)=>Promise<any>,refresh=false){
  const input=roots.filter(root=>!root.lazyRemote).map(root=>({id:root.id,root:root.root.replaceAll('\\','/'),key:root.remote?'remote:'+(root.host?.id??root.owner.employee??root.id):'local',remote:root.remote,host:root.host,owner:root.owner,members:root.members,memberOwners:root.memberOwners,readOnly:root.readOnly})),next=JSON.stringify(input)
  if(signature===next&&(!refresh&&(pending||remotePending||Date.now()-preparedAt<600000)))return
  signature=next;preparedAt=Date.now();pending=true;remoteErrors=[];const token=++epoch
  let configured:any
  try{configured=await request('configure',{roots:input})}catch(error){if(epoch===token){pending=false;preparedAt=0;signature=''}throw error}
  const eligibleRemotes=(configured.remoteSources as string[]).filter(id=>{
   if(refresh)return true
   const root=roots.find(r=>r.id===id)
   const hostKey=root?.host?.id??root?.owner.employee??id
   const failedAt=failedRemoteAt.get(hostKey)
   return !failedAt||Date.now()-failedAt>=REMOTE_FAILURE_COOLDOWN_MS
  })
  remotePending=eligibleRemotes.length
  // Remote scopes remain on their original execution host; metadata only crosses the API.
  // Offline SSH hosts enter a 5-minute cooldown after a background error so passive reads stay fast.
  for(const id of eligibleRemotes){const root=roots.find(root=>root.id===id)!;const hostKey=root.host?.id??root.owner.employee??id;void (async()=>{
   if(!inventory)throw Error('Remote asset inventory is unavailable')
   let cursor=0,firstRequest=true
   do{if(epoch!==token)return;const page=await inventory({...root.scope,path:'.'},{cursor,refresh:refresh&&firstRequest});firstRequest=false;if(epoch!==token)return;if(page.indexing){await new Promise(r=>setTimeout(r,500));continue}await request('remote',{root:root.id,entries:page.entries??[],directories:page.directories??[]});cursor=page.nextCursor??-1;if(page.errors?.length)remoteErrors.push(...page.errors)}while(cursor!==-1)
   failedRemoteAt.delete(hostKey)
  })().catch(error=>{failedRemoteAt.set(hostKey,Date.now());if(epoch===token)remoteErrors.push(root.label+': '+error.message)}).finally(()=>{if(epoch===token)remotePending--})}
 },
 async counts(nodes:AssetNode[],hidden=false,filters:Record<string,unknown>={}){const physical=nodes.filter(node=>node.directory&&node.location?.asset);if(!physical.length)return nodes;const counted=await request('stats',{nodes:physical,hidden,filters});const byId=new Map(counted.map((node:AssetNode)=>[node.id,node]));return nodes.map(node=>byId.get(node.id)??node) as AssetNode[]},
 async children(root:string,args:Record<string,unknown>){return request('children',{root,...args})},
 async treeCounts(tree:AssetNode,filters:Record<string,unknown>={}):Promise<AssetNode>{
  // Send one flat list of physical directories instead of posting every node
  // together with its full subtree (O(N * depth) structured cloning).
  const physical:Array<{id:string;directory:true;location:NonNullable<AssetNode['location']>}>=[];const seen=new Set<string>()
  const collect=(node:AssetNode)=>{const location=node.location;if(node.directory&&location?.asset&&!seen.has(node.id)){seen.add(node.id);physical.push({id:node.id,directory:true,location})}for(const child of node.children??[])collect(child)}
  collect(tree)
  const [counted,status]=await Promise.all([
   physical.length?request('stats',{nodes:physical,hidden:false,filters}):Promise.resolve([]),
   request('status',{}),
  ])
  const byId=new Map<string,AssetNode>()
  for(const node of counted as AssetNode[])byId.set(node.id,node)
  // Roll the counts up in memory with the previous outside/external semantics.
  const visit=(node:AssetNode):AssetNode=>{
   if(node.location){
    const countedNode:AssetNode={...node,...(byId.get(node.id)??{})},children=(node.children??[]).map(visit),outside=children.filter(child=>child.external),known=countedNode.fileCount!==undefined&&outside.every(child=>child.fileCount!==undefined)
    return {...countedNode,children:children.length?children:undefined,...(known?{fileCount:countedNode.fileCount!+outside.reduce((n,child)=>n+child.fileCount!,0),nonemptyFolders:(countedNode.nonemptyFolders??0)+outside.filter(child=>child.fileCount!>0).length}:{})}
   }
   const children=(node.children??[]).map(visit),known=children.every(child=>child.fileCount!==undefined)
   return {...node,children,nonemptyFolders:known?children.filter(child=>(child.fileCount??0)>0).length:undefined,...(known?{fileCount:children.reduce((n,child)=>n+(child.fileCount??0),0)}:{})}
  }
  return {...visit(tree),indexing:pending||remotePending>0,errors:[...status.errors,...remoteErrors]} as AssetNode
 },
 async search(args:Record<string,unknown>):Promise<AssetPage>{const page=await request('search',args);return {...page,indexing:page.indexing||remotePending>0,errors:[...page.errors,...remoteErrors]}},
 async status():Promise<{indexing:boolean;errors:string[]}>{const s=await request('status',{});return {indexing:Boolean(s?.indexing)||pending||remotePending>0,errors:[...(Array.isArray(s?.errors)?s.errors:[]),...remoteErrors]}},
 async close(){epoch++;remotePending=0;await worker?.terminate();worker=undefined;signature='';for(const reply of replies.values())reply.reject(Error('Asset index closed'));replies.clear()}
}
