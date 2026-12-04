import {randomUUID,createHash} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {FileEndpoint} from './transfers'
import {workspaceFiles} from './files'
import {remoteFiles,closeRemote} from './tunnel'
import {requestContext} from './request-context'
import type {FileLocation} from '../shared/transfers'
const CHUNK=256*1024
const UPLOAD_IDLE_TTL_MS=15*60*1000
const owner=()=>JSON.stringify([requestContext().principal,requestContext().clientId??'cli'])
type Upload={id:string;owner:string;target:FileEndpoint;to:FileLocation;name:string;bytes:number;offset:number;stage:string;busy:boolean;updatedAt:number;reservation?:string}
const uploads=new Map<string,Upload>(),reservations=new Set<string>()
const join=(a:string,b:string)=>[a==='.'?'':a,b].filter(Boolean).join('/')
const uploadRemoteKey=(id:string,end:FileEndpoint)=>'upload-'+id+'-'+createHash('sha256').update(JSON.stringify(end.remote??null)).digest('hex').slice(0,16)
const call=async(id:string,end:FileEndpoint,operation:string,args:Record<string,unknown>)=>{await end.validate?.(operation,args);const payload=end.allowManagedChannel&&end.remote?{...args,allowManagedChannel:true}:args;const result=operation==='copy-commit'&&end.commit?await end.commit(payload):end.read?await end.read(operation,payload):end.remote?await remoteFiles(uploadRemoteKey(id,end),end.remote,operation,payload):workspaceFiles(end.root,operation,payload);if(operation==='copy-commit')end.changed?.();return result}
const get=(id:string)=>{const value=uploads.get(id);if(!value||value.owner!==owner())throw Error('Unknown upload');return value}
async function pruneStaleUploads(){
  const cutoff=Date.now()-UPLOAD_IDLE_TTL_MS
  for(const [id,value] of uploads){
    if(value.busy||value.updatedAt>=cutoff)continue
    uploads.delete(id)
    if(value.reservation)reservations.delete(value.reservation)
    try{await call(id,value.target,'copy-remove',{path:value.stage})}catch{}
    closeRemote(uploadRemoteKey(id,value.target))
  }
}
export async function beginUpload(to:FileLocation,target:FileEndpoint,name:string,bytes:number,unique=false){
  await pruneStaleUploads()
  if(uploads.size>=64)throw Error('Too many uploads; finish or cancel existing uploads')
  if(typeof name!=='string'||!name||name==='.'||name==='..'||/[\\/\0\r\n]/.test(name)||name==='.aexus-bot'||name.startsWith('.agents-transfer-'))throw Error('Invalid upload filename')
  if(!Number.isSafeInteger(bytes)||bytes<0||bytes>2*1024*1024*1024)throw Error('Files must be at most 2 GiB')
  const id=randomUUID()
  let reservation:string|undefined,stageCreated=false
  const stage=join(target.path,'.agents-transfer-'+id)
  try{
    const info=await call(id,target,'copy-info',{path:target.path})
    if(!info.directory||info.symlink)throw Error('Upload destination must be an existing directory')
    if(unique){const extension=path.extname(name),stem=name.slice(0,name.length-extension.length);let index=1
      while(true){const key=JSON.stringify([target.remote??null,target.root,target.path,name]),exists=await call(id,target,'copy-info',{path:join(target.path,name)})
        if(!exists.exists&&!reservations.has(key)){reservations.add(key);reservation=key;break}
        name=stem+' ('+(++index)+')'+extension
      }
    }else if((await call(id,target,'copy-info',{path:join(target.path,name)})).exists)throw Error('A file with this name already exists')
    await call(id,target,'mkdir',{path:stage})
    stageCreated=true
    const value={id,owner:owner(),target,to,name,bytes,offset:0,stage,busy:false,updatedAt:Date.now(),reservation}
    uploads.set(id,value)
    if(bytes===0)await call(id,target,'copy-write',{path:stage+'/payload',offset:0,data:'',final:true,mode:0o600})
    return {id,chunkBytes:CHUNK,size:bytes,name}
  }catch(error){
    uploads.delete(id)
    if(reservation)reservations.delete(reservation)
    if(stageCreated){try{await call(id,target,'copy-remove',{path:stage})}catch{}}
    closeRemote(uploadRemoteKey(id,target))
    throw error
  }
}
export async function uploadChunk(id:string,offset:number,data:string){
  const value=get(id)
  if(value.busy)throw Error('Wait for the previous upload chunk')
  if(offset!==value.offset||typeof data!=='string'||data.length>349528||!/^[A-Za-z0-9+/]*={0,2}$/.test(data))throw Error('Invalid upload chunk or offset')
  const bytes=Buffer.from(data,'base64').length
  if(bytes<1||bytes>CHUNK||offset+bytes>value.bytes)throw Error('Invalid chunk size')
  value.busy=true
  try{await call(id,value.target,'copy-write',{path:value.stage+'/payload',offset,data,final:offset+bytes===value.bytes,mode:0o600});value.offset+=bytes;value.updatedAt=Date.now();return {id,offset:value.offset}}
  finally{value.busy=false}
}
export async function commitUpload(id:string){
  const value=get(id)
  if(value.busy||value.offset!==value.bytes)throw Error('Upload is incomplete')
  value.busy=true
  try{
    const destination=join(value.target.path,value.name)
    await call(id,value.target,'copy-commit',{path:value.stage+'/payload',to:destination})
    await call(id,value.target,'copy-remove',{path:value.stage})
    uploads.delete(id);if(value.reservation)reservations.delete(value.reservation);closeRemote(uploadRemoteKey(id,value.target))
    return {id,state:'completed',destination:value.target.referencePrefix?value.target.referencePrefix+'/'+destination:destination,bytes:value.bytes}
  }finally{value.busy=false}
}
export async function abortUpload(id:string){
  const value=get(id);if(value.busy)throw Error('Wait for the active chunk before cancellation')
  await call(id,value.target,'copy-remove',{path:value.stage});uploads.delete(id);if(value.reservation)reservations.delete(value.reservation);closeRemote(uploadRemoteKey(id,value.target));return {cancelled:true}
}
export async function downloadInfo(target:FileEndpoint){
  const result=await call('download',target,'copy-info',{path:target.path})
  if(!result.exists||result.directory||result.symlink||result.regular===false)throw Error('Choose a regular file to download')
  return {bytes:result.bytes,modifiedAt:result.modifiedAt,remote:Boolean(target.remote),...(result.version?{version:result.version}:{}),...(target.name?{name:target.name}:{})}
}
export async function downloadChunk(target:FileEndpoint,offset:number,modifiedAt?:number){
  const info=await downloadInfo(target)
  if(modifiedAt!==undefined&&info.modifiedAt!==modifiedAt)throw Error('File changed during download; retry')
  if(!Number.isSafeInteger(offset)||offset<0||offset>info.bytes)throw Error('Invalid download offset')
  return {...await call('download',target,'copy-read',{path:target.path,offset,length:CHUNK}),totalBytes:info.bytes,modifiedAt:info.modifiedAt}
}
/** A desktop/CLI download streams to a local staging file, never a giant renderer Blob. */
export async function saveDownload(target:FileEndpoint,destination:string,overwrite=false){
  if(!path.isAbsolute(destination))throw Error('Choose an absolute Core-host download path')
  if(fs.existsSync(destination)&&!overwrite)throw Error('Download destination already exists')
  const info=await downloadInfo(target),stage=path.join(path.dirname(destination),'.agents-download-'+randomUUID()),fd=fs.openSync(stage,'wx',0o600)
  let offset=0
  try{
    while(offset<info.bytes){const chunk=await downloadChunk(target,offset,info.modifiedAt),data=Buffer.from(chunk.data,'base64');if(!data.length)throw Error('File ended before its advertised size');let done=0;while(done<data.length)done+=fs.writeSync(fd,data,done,data.length-done,offset+done);offset+=data.length}
    const after=await downloadInfo(target);if(after.modifiedAt!==info.modifiedAt||after.bytes!==info.bytes||info.version&&after.version!==info.version)throw Error('File changed during download; retry')
    fs.fsyncSync(fd);fs.closeSync(fd)
    if(overwrite)fs.renameSync(stage,destination);else{fs.linkSync(stage,destination);fs.unlinkSync(stage)}
    return {path:destination,bytes:offset,saved:true}
  }catch(error){try{fs.closeSync(fd)}catch{};fs.rmSync(stage,{force:true});throw error}
}
export async function closeUploads(){for(const value of uploads.values())try{await call(value.id,value.target,'copy-remove',{path:value.stage});closeRemote('upload-'+value.id+'-'+createHash('sha256').update(JSON.stringify(value.target.remote??null)).digest('hex').slice(0,16))}catch{};uploads.clear();reservations.clear()}
