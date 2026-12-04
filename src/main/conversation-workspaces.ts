import {cloudHostTarget,getCloudHost} from './cloud-hosts'
import {remoteFiles} from './tunnel'
import type {GroupStorage} from '../shared/storage-folder'
import {imageDimensions} from './image-dimensions'
import {requireGroupExport} from './group-history'
import {isAppAdministrator} from './application-authority'
import {channelMemberIds} from './channel-members'
import {directoryName} from '../shared/directory-names'
import {directoryPath} from './directory-aliases'
import {attachmentPaths,attachmentInfo,type MessageAttachment} from '../shared/message-attachments'
import fs from 'node:fs'
import path from 'node:path'
import {APP_HOME} from '../shared/core-paths'
import {WORKSPACE_FILE_PREFIX,CONVERSATION_WORKSPACE_COMMANDS,type ConversationWorkspace} from '../shared/conversation-workspaces'
import type {FileLocation} from '../shared/transfers'
import {authorize,requestContext,withCaller} from './authorization'
import {readStore} from './store'
import {employeeSettings} from '../shared/types'
import {catalog} from './chat-group-store'
import {all,one} from './channel-store'
import {atomicJson,readJson} from './atomic-file'
import {workspaceFiles,workspacePath} from './files'
import {startTransfer,getTransfer,cancelTransfer,type FileEndpoint} from './transfers'
import {fileVersion} from './read-cache'
import {withGroupFileMutation,moveGroupFileReferences} from './group-file-mutations'

type Identity={conversation:string;kind:'group'|'channel';id:string;name:string;memberIds:string[];storage?:GroupStorage}
type Directory={version:1;folderName:string;members:Record<string,string>}
const copies=new Map<string,string>()
const owner=()=>JSON.stringify([requestContext().principal,requestContext().credentialHash])
let filesChanged:(conversation:string)=>void=()=>{}
export function setConversationFilesEmitter(handler:typeof filesChanged){filesChanged=handler}
export const sharedFilesChanged=(conversation:string)=>filesChanged(conversation)
const safeName=(value:string)=>{const name=Array.from(value.replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').replace(/[. ]+$/,'').trim()).slice(0,90).join('');return !name||/^\.+$/.test(name)?'Untitled':/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)?'_'+name:name}
function identity(value:unknown):Identity{
 if(typeof value!=='string'||!/^(group|channel):[a-zA-Z0-9_-]+$/.test(value))throw Error('Choose a group or channel conversation')
 const [kind,id]=value.split(':') as ['group'|'channel',string]
 const item=kind==='group'?catalog().groups.find(group=>group.id===id):one('SELECT c.name,c.admin_ids,cst.config AS storage_config FROM channels c LEFT JOIN channel_storage cst ON cst.channel_id=c.id WHERE c.id=?',id)
 if(!item)throw Error('Conversation no longer exists')
 const ids=kind==='group'?(item as {memberIds:string[]}).memberIds:channelMemberIds(id)
 const active=new Set(readStore().sessions.filter(card=>!card.deleting).map(card=>card.id))
 let storage:GroupStorage|undefined
 if(kind==='group'&&(item as any).storage){
  storage=(item as any).storage
 }else if(kind==='channel'&&(item as any).storage_config){
  try{
   const parsed=JSON.parse(String((item as any).storage_config))
   if(parsed&&(parsed.kind==='local'||parsed.kind==='remote')&&typeof parsed.directory==='string'&&parsed.directory.trim()){
    storage={kind:parsed.kind,directory:parsed.directory,...(parsed.kind==='remote'&&parsed.hostId?{hostId:String(parsed.hostId)}:{})}
   }
  }catch{}
 }
 return {conversation:value,kind,id,name:item.name,memberIds:ids.filter((id:string)=>active.has(id)),...(storage?{storage}:{})}
}
function allowed(value:unknown){
 authorize('conversation.workspace');const info=identity(value),principal=requestContext().principal
 if(!isAppAdministrator(principal)&&principal.kind==='agent'&&!info.memberIds.includes(principal.employeeId))throw Error('Shared files require current conversation membership')
 return info
}
function directory(root:string,create=true){
 try{const stat=fs.lstatSync(root);if(stat.isSymbolicLink()||!stat.isDirectory())throw Error('Shared workspace directory was replaced')}
 catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;if(create)fs.mkdirSync(root,{mode:0o700})}
 return root
}
function layout(info:Identity,create=true){
 if((info.kind==='group'||info.kind==='channel')&&info.storage){
  const remote=info.storage.kind==='remote'?cloudHostTarget(info.storage.hostId!,info.storage.directory):undefined
  const paths=remote?(remote.os==='windows'?path.win32:path.posix):path
  if(!remote&&create)directory(info.storage.directory,true)
  return {root:info.storage.directory,data:{version:1 as const,folderName:paths.basename(info.storage.directory),members:{} as Record<string,string>},remote}
 }
 if(create)fs.mkdirSync(APP_HOME,{recursive:true,mode:0o700});let base=fs.existsSync(APP_HOME)?fs.realpathSync(APP_HOME):path.resolve(APP_HOME)
 for(const part of ['conversation-workspaces',info.kind,info.id])base=directory(path.join(base,part),create)
 const file=path.join(base,'workspace.json')
 if(fs.existsSync(file)&&fs.lstatSync(file).isSymbolicLink())throw Error('Shared workspace metadata cannot be a symlink')
 const data=readJson<Directory>(file,()=>({version:1,folderName:directoryName(info.name,'conversation'),members:{}}),value=>!!value&&typeof value==='object'&&(value as Directory).version===1&&typeof (value as Directory).folderName==='string'&&!!(value as Directory).members&&typeof (value as Directory).members==='object'&&!Array.isArray((value as Directory).members))
 if(safeName(data.folderName)!==data.folderName||Object.values(data.members).some(name=>typeof name!=='string'||safeName(name)!==name))throw Error('Invalid shared workspace directory metadata')
 // Initial names are durable: later display renames do not move a running workspace.
 const root=directory(path.join(base,data.folderName),create),cards=readStore().sessions
 let changed=!fs.existsSync(file)
 for(const id of info.kind==='channel'?info.memberIds:[]){
  if(!data.members[id]){
   const name=directoryName(cards.find(card=>card.id===id)!.title,'employee'),used=new Set(Object.values(data.members).map(value=>value.toLocaleLowerCase()))
   let candidate=name,index=1
   while(used.has(candidate.toLocaleLowerCase())||fs.existsSync(path.join(root,candidate)))candidate=name.slice(0,60)+'-'+id.slice(-8).replace(/[^a-z0-9]/gi,'')+(index++>1?'-'+index:'')
   data.members[id]=candidate;changed=true
  }
  directory(path.join(root,data.members[id]),create)
 }
 if(changed&&create)atomicJson(file,data)
 return {root,data}
}
export function workspaceForMember(conversation:string,employeeId?:string,create=true):ConversationWorkspace{
 const info=identity(conversation)
 if(employeeId&&!info.memberIds.includes(employeeId))throw Error('Employee is not a current conversation member')
 const {root,data,remote}=layout(info,create),cards=readStore().sessions,card=cards.find(card=>card.id===employeeId),memberDirectory=info.kind==='channel'&&employeeId?data.members[employeeId]:undefined
 return {conversation,name:info.name,root,folderName:data.folderName,...(info.storage?{storage:info.storage}:{}),members:info.memberIds.map(id=>({employeeId:id,name:cards.find(card=>card.id===id)!.title,...(info.kind==='channel'?{directory:data.members[id]}:{})})),...(memberDirectory?{memberDirectory,memberPath:path.join(root,memberDirectory)}:{}),...(card?{personalWorkspace:card.cwd}:{}),nativeAccess:remote?!!card&&employeeSettings(readStore(),card).hostId===info.storage?.hostId:!card||employeeSettings(readStore(),card).mode!=='cloud'&&card.kind!=='cloud-native-worker',policy:info.kind==='group'?'Group files are shared conversation content, not employee workspaces. Every member has equal file rights. Employees keep only their assigned execution workspace; joining never creates a member folder or changes the execution directory. Existing shared files remain in place.':'Authorized channel members read shared files and edit their own named subfolder; user and Secretary administer all content. Existing paths remain stable.'}
}
function relative(value:unknown='.'){
 if(typeof value!=='string'||!value||value.includes('\0')||value.includes('\\')||path.isAbsolute(value))throw Error('Use a relative shared file path')
 const result=value.startsWith(WORKSPACE_FILE_PREFIX)?value.slice(WORKSPACE_FILE_PREFIX.length):value
 if(result.split('/').some(part=>part==='..'||['.aexus-bot','.margin-reader','.aexus-channel'].includes(part.toLowerCase())||part.toLowerCase().startsWith('.agents-transfer-')||part.toLowerCase().startsWith('.aexus-channel-migrate-')))throw Error('Shared file path is reserved or outside the workspace')
 return path.posix.normalize(result)
}
function noLinks(root:string,value:string){
 const resolved=workspacePath(root,value),parts=path.relative(root,resolved).split(path.sep).filter(Boolean)
 let current=root
 for(const part of parts){current=path.join(current,part);try{if(fs.lstatSync(current).isSymbolicLink())throw Error('Shared files cannot follow symbolic links')}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error}}
 return resolved
}
/** One endpoint for local and host-backed group files, with membership checked for every I/O. */
export function conversationFileEndpoint(conversation:string,value:string,destination=false):FileEndpoint{
 const info=allowed(conversation),{root,data,remote}=layout(info),file=remote?relative(value):directoryPath(root,relative(value)),principal=requestContext().principal,context=requestContext(),binding=JSON.stringify(info.storage??null),hostStamp=remote?getCloudHost(info.storage!.hostId!).updatedAt:undefined
 const writable=(candidate:string)=>{
  if(info.kind==='group'||isAppAdministrator(principal)||principal.kind!=='agent'||candidate.split('/')[0]===data.members[principal.employeeId])return
  throw Error('Only your named conversation subfolder is writable; user and Secretary manage shared files')
 }
 const validate=(operation:string,args:Record<string,any>)=>withCaller(context,()=>{
  const current=allowed(conversation);if(JSON.stringify(current.storage??null)!==binding||remote&&getCloudHost(current.storage!.hostId!).updatedAt!==hostStamp||remote&&JSON.stringify(cloudHostTarget(current.storage!.hostId!,root))!==JSON.stringify(remote))throw Error('Shared storage changed; retry the operation')
  if(!remote){noLinks(root,String(args.path??file));if(args.to!==undefined)noLinks(root,String(args.to))}
  if(destination){writable(String(args.path??file));if(args.to!==undefined){if(operation==='same-host-copy'){if(!String(args.to).split('/').some(part=>/^\.agents-transfer-[a-f0-9-]{36}$/.test(part)))throw Error('Invalid same-host-copy staging path')}else{relative(String(args.to));writable(String(args.to));if(info.kind==='channel'&&operation==='copy-commit'&&Object.values(data.members).includes(String(args.to)))throw Error('Named member workspace identities cannot be replaced')}}}
 })
 if(destination)writable(file)
 const read=(info.kind==='group'||(info.kind==='channel'&&!!remote))?async(operation:string,args:Record<string,any>)=>withCaller(context,async()=>{
  validate(operation,args)
  const connId=(info.kind==='group'?'group-files-':'channel-files-')+info.id
  const io=(method:string,input:Record<string,any>)=>remote?remoteFiles(connId,remote,method,{...input,strictLinks:true}):Promise.resolve(workspaceFiles(root,method,{...input,literalPaths:true},{by:input.by,keepReceipt:input.keepReceipt,expectedVersion:input.expectedVersion}))
  const result=await io(operation,args)
  if(operation==='move'&&info.kind==='group'){
   try{moveGroupFileReferences(info.id,args.path,args.to,value=>remote?value:directoryPath(root,value))}
   catch(error){try{await io('move',{path:args.to,to:args.path})}catch{throw Error('The file moved, but its references could not be saved. The file is retained at '+args.to+'. Refresh before retrying.')}throw error}
  }
  validate(operation,args);return result
 }):undefined
 return {root,path:file,...(remote?{remote}:{}),...(read?{read}:{}),changed:()=>sharedFilesChanged(conversation),validate}
}
export async function sharedFileIO(end:FileEndpoint,operation:string,args:Record<string,any>={}){
 await end.validate?.(operation,args)
 const payload=end.allowManagedChannel&&end.remote?{...args,allowManagedChannel:true}:args
 return end.read?end.read(operation,payload):end.remote?remoteFiles('shared-file-io',end.remote,operation,payload):workspaceFiles(end.root,operation,payload,{by:args.by,keepReceipt:args.keepReceipt,expectedVersion:args.expectedVersion})
}

export async function conversationFile(args:Record<string,any>){
 authorize('conversation.file',args)
 if(args.operation!=='move'||!String(args.conversation).startsWith('group:'))return performConversationFile(args)
 return withGroupFileMutation(args.conversation,async()=>{
  const info=allowed(args.conversation),{root,remote}=layout(info),from=remote?relative(args.path):directoryPath(root,relative(args.path)),to=remote?relative(args.to):directoryPath(root,relative(args.to))
  const result=await performConversationFile(args,false)
  if(!remote){
   try{moveGroupFileReferences(info.id,from,to,value=>directoryPath(root,value))}
   catch(error){try{await performConversationFile({conversation:args.conversation,operation:'move',path:to,to:from},false)}catch{throw Error('The file moved, but its references could not be saved. The file is retained at '+to+'. Refresh before retrying.')}throw error}
  }
  sharedFilesChanged(info.conversation);return result
 })
}
async function performConversationFile(args:Record<string,any>,notify=true){
 authorize('conversation.file',args)
 const info=allowed(args.conversation),{root,data,remote}=layout(info),principal=requestContext().principal,operation=args.operation
 const operations={list:'list',read:'read',image:'read-image',info:'copy-info',chunk:'copy-read',write:'write',mkdir:'mkdir',move:'move',trash:'trash',restore:'restore'} as const
 if(!Object.hasOwn(operations,operation))throw Error('Choose a supported shared file operation')
 const writing=['write','mkdir','move','trash','restore'].includes(operation),rootRestore=operation==='restore'&&typeof args.id==='string'&&args.id.startsWith('root:'),file=remote?relative(args.path??'.'):directoryPath(root,relative(args.path??'.')),target=args.to===undefined?undefined:remote?relative(args.to):directoryPath(root,relative(args.to))
 if(operation==='write'&&(typeof args.content!=='string'||Buffer.byteLength(args.content)>4*1024*1024))throw Error('Shared text writes must be at most 4 MiB')
 if(remote){
  const end=conversationFileEndpoint(info.conversation,file,writing),id=rootRestore?args.id.slice(5):args.id
  if(operation==='restore'){const receipt=await sharedFileIO(end,'trash-info',{id});relative(receipt.path)}
  const result=await sharedFileIO(end,operations[operation as keyof typeof operations],{...args,path:file,...(target?{to:target}:{}),...(id?{id}:{}),offset:args.offset??0,length:262144,by:principal})
  if(writing&&notify)sharedFilesChanged(info.conversation)
  if(operation==='list')return {...result,path:result.path==='.'?'':result.path,entries:result.entries.filter((entry:any)=>!['.aexus-bot','.margin-reader','.aexus-channel'].includes(entry.name.toLowerCase())&&!entry.name.startsWith('.agents-transfer-')&&!entry.name.startsWith('.aexus-channel-migrate-')).map((entry:any)=>({...entry,managed:false,writable:true}))}
  if(operation==='trash')return {...result,id:'root:'+result.id}
  return result
 }
 if(info.kind!=='group'&&operation==='mkdir'&&!isAppAdministrator(principal)&&principal.kind==='agent'&&!file.startsWith(data.members[principal.employeeId]+'/'))throw Error('Create directories inside your own member workspace')
 if(rootRestore){
  if(info.kind!=='group'&&!isAppAdministrator(principal))throw Error('Only the user or Secretary may restore root files')
  const id=args.id.slice(5);if(!/^[a-f0-9-]{36}$/.test(id))throw Error('Invalid trash identity')
  const manifest=noLinks(root,'.aexus-bot/trash/'+id+'.json'),original=JSON.parse(fs.readFileSync(manifest,'utf8')).path
  if(typeof original!=='string'||info.kind!=='group'&&relative(original).split('/').length!==1||info.kind==='channel'&&Object.values(data.members).includes(original)||info.kind!=='group'&&!fs.lstatSync(noLinks(root,'.aexus-bot/trash/'+id)).isFile())throw Error('Cannot restore a managed workspace identity')
  conversationFileEndpoint(info.conversation,original,true).validate?.(operation,{path:original})
 }
 const end=conversationFileEndpoint(info.conversation,operation==='restore'&&info.kind!=='group'&&!isAppAdministrator(principal)&&principal.kind==='agent'&&!rootRestore?data.members[principal.employeeId]:file,writing)
 if(target!==undefined)conversationFileEndpoint(info.conversation,target,true)
 end.validate?.(operation,{...(operation==='restore'?{}:{path:file}),...(target!==undefined?{to:target}:{})})
 if(info.kind==='channel'&&writing&&operation!=='restore'&&(Object.values(data.members).includes(file)||target!==undefined&&Object.values(data.members).includes(target)))throw Error('Named employee workspace folders cannot be replaced, renamed or removed')
 const own=!isAppAdministrator(principal)&&principal.kind==='agent'?data.members[principal.employeeId]:undefined,rootWrite=writing&&info.kind==='group',useOwn=writing&&!!own&&info.kind!=='group',subroot=useOwn?path.join(root,own!):root
 const strip=(value:string)=>useOwn?path.relative(subroot,path.join(root,value)):value
 const result=workspaceFiles(subroot,operations[operation as keyof typeof operations],{...args,...(rootRestore?{id:args.id.slice(5)}:{}),path:operation==='restore'?'.':strip(file),...(target?{to:strip(target)}:{}),offset:args.offset??0,length:262144,...(info.kind==='group'||info.kind==='channel'&&!useOwn?{literalPaths:true}:{})})
 if(writing&&notify)sharedFilesChanged(info.conversation)
 if(operation==='info')return {...result,version:fileVersion(noLinks(root,file))}
 if(operation==='list')return {...result,path:(result.path??'').split(path.sep).join('/'),entries:result.entries!.filter((entry:{name:string})=>!['.aexus-bot','.margin-reader','.aexus-channel'].includes(entry.name.toLowerCase())&&!entry.name.startsWith('.agents-transfer-')&&!entry.name.startsWith('.aexus-channel-migrate-')).map((entry:{path:string})=>({...entry,path:entry.path.split(path.sep).join('/'),managed:info.kind==='channel'&&Object.values(data.members).includes(entry.path),writable:info.kind==='group'||isAppAdministrator(principal)||entry.path.split(path.sep)[0]===own}))}
 if(operation==='trash'&&rootWrite)return {...result,id:'root:'+result.id}
 return result.path?{...result,path:(useOwn?[own,result.path].join('/'):result.path).split(path.sep).join('/')}:result
}
export function conversationWorkspaceRequest(command:string,args:Record<string,any>,resolveEndpoint:(location:FileLocation,destination:boolean)=>FileEndpoint){
 authorize(command,args);const principal=requestContext().principal,contract=CONVERSATION_WORKSPACE_COMMANDS.find(value=>value.name===command)
 if(!contract)throw Error('Unknown conversation workspace command')
 for(const key of ['create','hidden','cancel'])if(args[key]!==undefined&&typeof args[key]!=='boolean')throw Error(key+' must be boolean')
 for(const key of Object.keys(args))if(args[key]!==undefined&&!Object.hasOwn(contract.inputSchema.properties,key))throw Error('Unknown shared workspace field: '+key)
 if(command==='conversation.file')return conversationFile(args)
 if(command==='conversation.workspace'){const info=allowed(args.conversation),employee=args.employee??(!isAppAdministrator(principal)&&principal.kind==='agent'?principal.employeeId:undefined);if(!isAppAdministrator(principal)&&principal.kind==='agent'&&employee!==principal.employeeId)throw Error('Choose your own employee identity');return workspaceForMember(info.conversation,employee)}
 if(command==='conversation.workspaces'){
  const employee=args.employee??(!isAppAdministrator(principal)&&principal.kind==='agent'?principal.employeeId:undefined)
  if(!isAppAdministrator(principal)&&principal.kind==='agent'&&employee!==principal.employeeId)throw Error('Choose your own employee identity')
  if(employee&&!readStore().sessions.some(card=>card.id===employee&&!card.deleting))throw Error('Unknown employee')
  const refs=[...catalog().groups.map(g=>'group:'+g.id),...all('SELECT id FROM channels').map(c=>'channel:'+c.id)]
  return refs.filter(ref=>!employee||identity(ref).memberIds.includes(employee)).map(ref=>workspaceForMember(allowed(ref).conversation,employee))
 }
 if(command==='conversation.copy'){
  const endpoint=(value:any,destination:boolean):{ref:FileLocation;endpoint:FileEndpoint}=>{
   if(!value||typeof value!=='object'||Object.keys(value).some(key=>!['conversation','employee','path'].includes(key))||!!value.conversation===!!value.employee)throw Error('A copy location needs conversation or employee, and path')
   if(value.conversation)return {ref:{conversation:value.conversation,path:relative(value.path)},endpoint:conversationFileEndpoint(value.conversation,value.path,destination)}
   const employee=value.employee==='self'&&principal.kind==='agent'?principal.employeeId:value.employee
   if(typeof employee!=='string'||!isAppAdministrator(principal)&&principal.kind==='agent'&&employee!==principal.employeeId)throw Error('Copies may use only your own personal workspace')
   const ref={employee,path:relative(value.path)},base=resolveEndpoint(ref,destination),context=requestContext()
   return {ref,endpoint:{...base,validate:()=>withCaller(context,()=>{authorize(command,args);const current=resolveEndpoint(ref,destination);if(current.root!==base.root||JSON.stringify(current.remote)!==JSON.stringify(base.remote))throw Error('Personal workspace changed during transfer')})}}
  }
  if(args.from?.conversation&&args.from.conversation!==args.to?.conversation)requireGroupExport(args.from.conversation)
  if(!args.from?.conversation&&!args.to?.conversation)throw Error('Choose at least one shared conversation workspace')
  const from=endpoint(args.from,false),to=endpoint(args.to,true),job=startTransfer(from.ref,to.ref,from.endpoint,to.endpoint)
  copies.set(job.id,owner());if(copies.size>200)for(const id of copies.keys()){if(copies.size<=200)break;try{if(['completed','failed','cancelled'].includes(getTransfer(id).state))copies.delete(id)}catch{copies.delete(id)}}
  return job
 }
 if(command==='conversation.transfer'){
  if(copies.get(args.id)!==owner())throw Error('Unknown shared copy for this caller')
  return args.cancel?cancelTransfer(args.id):getTransfer(args.id)
 }
 throw Error('Unknown conversation workspace command')
}

/** Publish stable shared-file references; bytes are fetched only when a recipient chooses. */
export async function sharedAttachments(conversation:string,images:unknown,files:unknown):Promise<MessageAttachment[]>{
 const photos=attachmentPaths(images),documents=attachmentPaths(files)
 if(!photos.length&&!documents.length)return []
 allowed(conversation)
 const read=async(value:string,kind:'image'|'file')=>{
  if(!value.startsWith(WORKSPACE_FILE_PREFIX))throw Error('Choose a file uploaded to this conversation')
  const end=conversationFileEndpoint(conversation,value)
  const img=kind==='image'?await sharedFileIO(end,'read-image',{path:end.path}):undefined
  const dims=img?(typeof img.width==='number'&&typeof img.height==='number'?{width:img.width,height:img.height}:typeof img.data==='string'?imageDimensions(Buffer.from(img.data,'base64')):undefined):undefined
  return attachmentInfo(value,await sharedFileIO(end,'copy-info',{path:end.path}),kind,img?.mimeType,dims)
 }
 return Promise.all([...photos.map(value=>read(value,'image')),...documents.map(value=>read(value,'file'))])
}
