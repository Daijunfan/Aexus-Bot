import type {Workspace,Page} from '../../shared/mission-notebook/types';
import {executeWorkspaceCommand} from '../../shared/mission-notebook/core/commands';
import {diffWorkspace,applyWorkspacePatch} from '../../shared/mission-notebook/core/patch';
import {isReadOnlyProperty} from '../../shared/mission-notebook/database/propertySchema';
import {CommandError} from '../../shared/mission-notebook/core/errors';
import {workspaceBacklinks} from '../../shared/mission-notebook/content/pageLinksSummary';
import {sourceClosure,syncedReferences} from '../../shared/mission-notebook/content/references';
export type PageScope={employeeId:string;employeeName?:string;rootId?:string;grants:{resourceId:string;read:boolean;write:boolean;create:boolean}[]};
function deny(reason=''):never{throw new CommandError('PAGE_ACCESS_DENIED','页面未授权此操作；请让用户或 Secretary 调整阅读、修改或新增权限'+(reason?' ['+reason+']':''));}
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
function checkReferences(before:unknown,after:unknown,workspace:Workspace,scope:PageScope,key=''){
 if(same(before,after))return;
 if(typeof after==='string'&&!['id','title','text','name','description','caption','alt'].includes(key)&&workspace.pages.some(p=>p.id===after)&&!pageRights(workspace,scope,after)?.read&&!(key==='parentId'&&pageRights(workspace,scope,after)?.create))deny('reference');
 if(Array.isArray(after))after.forEach((value,index)=>checkReferences(Array.isArray(before)?before[index]:undefined,value,workspace,scope,key));
 else if(after&&typeof after==='object')for(const [field,value]of Object.entries(after))checkReferences(before&&typeof before==='object'?(before as any)[field]:undefined,value,workspace,scope,field);
}
export function pageResources(workspace:Workspace|null){
 const pages=workspace?.pages??[];
 return [{id:'@root',title:'顶层页面',kind:'root',capabilities:['create']},...pages.filter(p=>!p.trashedAt&&!p.syncedSource).map(p=>({id:p.id,active:workspace?.activePageId===p.id,title:p.title||'Untitled',kind:p.database?'database':pages.find(parent=>parent.id===p.parentId)?.database?'record':'page',parentId:p.parentId??'@root',...(pages.find(parent=>parent.id===p.parentId)?.database?{inheritFrom:p.parentId}:{}),capabilities:['read','write','create']}))];
}
export function pageRights(workspace:Workspace,scope:PageScope,id:string){
 const direct=scope.grants.find(g=>g.resourceId===id);if(direct)return direct;if(id===scope.rootId)return scope.grants.find(g=>g.resourceId==='@root');
 const page=workspace.pages.find(p=>p.id===id);
 if(page?.database&&page.parentId){
  const hostGrant=scope.grants.find(g=>g.resourceId===page.parentId);
  if(hostGrant)return hostGrant;
 }
 const database=workspace.pages.find(p=>p.id===page?.parentId&&p.database);
 if(!database)return undefined;
 return scope.grants.find(g=>g.resourceId===database.id)??(database.parentId?scope.grants.find(g=>g.resourceId===database.parentId):undefined);
}
export function pageProjection(workspace:Workspace,scope:PageScope):Workspace{
 const visible=workspace.pages.filter(p=>!p.syncedSource&&pageRights(workspace,scope,p.id)?.read);
 const syncedIds=new Set<string>();
 for(const p of visible)for(const sid of sourceClosure(workspace.pages,p.blocks))syncedIds.add(sid);
 const syncedPages=workspace.pages.filter(p=>p.syncedSource&&!p.trashedAt&&syncedIds.has(p.id));
 const pages=[...visible,...syncedPages];
 const visibleIdSet=new Set(pages.map(p=>p.id));
 const actionRuns=(workspace.actionRuns??[]).filter(run=>visibleIdSet.has(run.sourceId)||visibleIdSet.has(run.ownerId));
 return {version:1,name:workspace.name,revision:workspace.revision,pages:structuredClone(pages),activePageId:null,expanded:[],recent:[],spaces:{},people:[],actionRuns:structuredClone(actionRuns),uniqueIds:Object.fromEntries(Object.entries(workspace.uniqueIds??{}).filter(([id])=>visibleIdSet.has(id))),settings:{authorName:scope.employeeName??scope.employeeId,theme:'system',sidebarWidth:240,sidebarHidden:false,spellcheck:true}};
}
export function assertPageUnlocked(page:Page|undefined|null):void{
 if(page?.locked)throw new CommandError('PAGE_LOCKED','页面已锁定，请先解锁');
}
const TRANSIENT_LOCKED_KEYS=new Set(['updatedAt','editedBy']);
function stripViewNavigationOnly(page:Page):Record<string,unknown>{
 const clone:Record<string,any>={...page};
 for(const k of TRANSIENT_LOCKED_KEYS)delete clone[k];
 if(clone.database){
  const {activeViewId:_a,views,...restDb}=clone.database;
  clone.database={...restDb,...(Array.isArray(views)?{views:views.map((v:Record<string,unknown>)=>{const {calendarDate:_c,...rv}=v;return rv;})}:{})};
 }
 return clone;
}
function stripTransientAndUniqueId(page:Page):Record<string,unknown>{
 const clone:Record<string,any>={...page};
 for(const k of TRANSIENT_LOCKED_KEYS)delete clone[k];
 delete clone.uniqueId;
 return clone;
}
export function assertLockedPagesRespected(before:Workspace|null,next:Workspace,options:{allowHumanUnlock:boolean;method?:string}):void{
 if(!before)return;
 const method=options.method??'';
 const beforeById=new Map(before.pages.map(p=>[p.id,p]));
 const nextById=new Map(next.pages.map(p=>[p.id,p]));
 for(const beforePage of before.pages){
  if(beforePage.syncedSource){
   const afterSync=nextById.get(beforePage.id);
   if((!afterSync||afterSync!==beforePage&&!same(beforePage,afterSync))&&syncedReferences(before,beforePage.id,true).some(ref=>beforeById.get(ref.pageId)?.locked)){
    throw new CommandError('PAGE_LOCKED','引用此同步块的页面已锁定，请先解锁');
   }
  }
  if(!beforePage.locked)continue;
  if(method==='fs.sync'&&beforePage.sourceFile&&beforePage.sourceFile.kind!=='directory')continue;
  const afterPage=nextById.get(beforePage.id);
  if(!afterPage)throw new CommandError('PAGE_LOCKED','页面已锁定，请先解锁');
  if(!afterPage.locked){
   if(!options.allowHumanUnlock)throw new CommandError('PAGE_LOCKED','仅真实用户可解锁页面');
   continue;
  }
  if(afterPage===beforePage)continue;
  if(['view.select','view.navigate','page.open','ui.command'].includes(method)&&same(stripViewNavigationOnly(beforePage),stripViewNavigationOnly(afterPage)))continue;
  if(method==='page.restore'&&beforePage.trashedAt&&!afterPage.trashedAt&&same({...stripTransientAndUniqueId(beforePage),trashedAt:undefined},{...stripTransientAndUniqueId(afterPage),trashedAt:undefined}))continue;
  if(!beforePage.uniqueId&&afterPage.uniqueId&&same(stripTransientAndUniqueId(beforePage),stripTransientAndUniqueId(afterPage)))continue;
  if(!same(beforePage,afterPage))throw new CommandError('PAGE_LOCKED','页面已锁定，请先解锁');
 }
 if(method!=='fs.sync'){
  for(const afterPage of next.pages){
   if(beforeById.has(afterPage.id)||!afterPage.parentId)continue;
   const parentBefore=beforeById.get(afterPage.parentId);
   const parentAfter=nextById.get(afterPage.parentId);
   if(parentBefore?.locked&&parentAfter?.locked!==false)throw new CommandError('PAGE_LOCKED','父页面已锁定，请先解锁');
  }
 }
}
export function checkPageChanges(before:Workspace,next:Workspace,scope:PageScope){
 assertLockedPagesRespected(before,next,{allowHumanUnlock:false});
 const changes=diffWorkspace(before,next).pages,created:{id:string;parentId:string}[]=[],newIds=new Set<string>();
 for(const change of changes){
  if(!change.after||change.after.trashedAt!==change.before?.trashedAt&&!!change.after.trashedAt){
   if(change.before?.locked)assertPageUnlocked(change.before);
   deny();
  }
  checkReferences(change.before,change.after,before,scope);
  if(change.before){
   if(change.before.locked)assertPageUnlocked(change.before);
   if(change.before.syncedSource){
    const refs=syncedReferences(before,change.id,true);
    if(!refs.length||refs.some(ref=>!pageRights(before,scope,ref.pageId)?.write))deny('synced-source:'+change.id);
    continue;
   }
   if(!pageRights(before,scope,change.id)?.write){
    const allowed=pageRights(before,scope,change.id)?.read,fields=new Set(Object.keys({...change.before,...change.after}).filter(k=>!same((change.before as any)[k],(change.after as any)[k])));
    const database=before.pages.find(p=>p.id===change.before!.parentId)?.database,derived=new Set(database?.columns.filter(isReadOnlyProperty).map(p=>p.id));
    const keys=new Set(Object.keys({...change.before.values,...change.after.values}));
    if(!allowed||[...fields].some(f=>!['updatedAt','values'].includes(f))||[...keys].some(k=>!same(change.before!.values[k],change.after!.values[k])&&!derived.has(k)))deny('modify:'+change.id+':'+[...fields].join(','));
   }
   if(change.after.parentId!==change.before.parentId&&!pageRights(before,scope,change.after.parentId??'@root')?.create)deny();
   if(change.after.space!==change.before.space)deny();
  }else{
   if(change.after.syncedSource){
    const refs=syncedReferences(next,change.id,true);
    if(!refs.length||refs.some(ref=>!pageRights(before,scope,ref.pageId)?.write&&!newIds.has(ref.pageId)))deny('synced-create:'+change.id);
    newIds.add(change.id);
    continue;
   }
   const parent=change.after.parentId??'@root',right=pageRights(before,scope,parent);
   if(!right?.create&&!newIds.has(parent))deny('create:'+parent);
   created.push({id:change.id,parentId:newIds.has(parent)?parent:right!.resourceId});newIds.add(change.id);
  }
 }
 return created;
}
const SCOPED_NOTEBOOK_METHOD_RE=/^(page|block|database|record|form|view|property|template|comment|sync|relation|subitem|dependency|reminder|repeat|button|automation)\./;
const SCOPED_NOTEBOOK_EXACT=new Set(['schema','search','workspace.get','guide','status','formula.evaluate','overview.get','overview.render','action.history','history.list','history.snapshot','history.restore']);
export async function executePageAccess(workspace:Workspace,scope:PageScope,method:string,params:Record<string,any>,fileRunner:(workspace:Workspace,method:string,params:Record<string,any>)=>Promise<{workspace?:Workspace;result:any}|undefined>):Promise<{workspace:Workspace;result:any;created:{id:string;parentId:string}[]}>{
 if(method==='batch'){
  if(!Array.isArray(params.operations))deny();let next=workspace;const results=[],created=[];
  for(const operation of params.operations){const value=await executePageAccess(next,scope,operation.method,operation.params??{},fileRunner);next=value.workspace;results.push(value.result);for(const item of value.created){scope.grants.push({resourceId:item.id,read:true,write:true,create:true});created.push(item);}}
  return {workspace:next,result:results,created};
 }
 if(!SCOPED_NOTEBOOK_METHOD_RE.test(method)&&!SCOPED_NOTEBOOK_EXACT.has(method))deny();
 const projected=pageProjection(workspace,scope);
 if(method==='status'){
  return {workspace,result:{apiVersion:1,revision:workspace.revision,initialized:true,pages:projected.pages.filter(p=>!p.trashedAt&&!p.syncedSource).length},created:[]};
 }
 if(method==='page.blocks'){
  const requestedIds:string[]=Array.isArray(params.pageIds)?params.pageIds.map(String):params.pageId?[String(params.pageId)]:[];
  const byId=new Map(projected.pages.map(p=>[p.id,p]));
  const pagesOut:Record<string,unknown>={};
  for(const pid of requestedIds){const found=byId.get(pid);if(found)pagesOut[pid]=found.blocks;}
  return {workspace,result:{pages:pagesOut,revision:workspace.revision},created:[]};
 }
 if(method==='page.backlinks'){
  const all=workspaceBacklinks(projected);
  if(typeof params.pageId==='string'&&params.pageId){
   if(!pageRights(workspace,scope,params.pageId)?.read)deny('backlinks:'+params.pageId);
   return {workspace,result:{pageId:params.pageId,backlinks:all[params.pageId]||[],revision:workspace.revision},created:[]};
  }
  return {workspace,result:{backlinks:all,revision:workspace.revision},created:[]};
 }
 if(['history.list','history.snapshot','history.restore'].includes(method)){
  const targetId=String(params.pageId||'');
  const right=pageRights(workspace,scope,targetId);
  if(!targetId||!(method==='history.list'?right?.read:right?.write))deny('history:'+targetId);
  if(method==='history.restore')assertPageUnlocked(workspace.pages.find(p=>p.id===targetId));
 }
 if(['page.update','record.update','page.write-markdown','page.move','page.favorite','page.trash','page.purge'].includes(method)&&typeof params.pageId==='string'){
  assertPageUnlocked(workspace.pages.find(p=>p.id===params.pageId));
 }
 if(scope.rootId&&['page.create','database.create'].includes(method)&&(!params.parentId||params.parentId==='root')){const root=workspace.pages.find(p=>p.id===scope.rootId);if(root&&!projected.pages.some(p=>p.id===root.id))projected.pages.push({...structuredClone(root),title:'Workspace',blocks:[],files:[],values:{}});params={...params,parentId:scope.rootId};}
 const operation=['page.read-markdown','page.write-markdown','history.list','history.snapshot','history.restore'].includes(method)?await fileRunner(projected,method,params):executeWorkspaceCommand(projected,method,params);
 if(!operation)deny();
 if(!operation.workspace||same(operation.workspace,projected))return {workspace,result:operation.result,created:[]};
 const changes=diffWorkspace(projected,operation.workspace);if(changes.pages.some(p=>!p.before&&workspace.pages.some(existing=>existing.id===p.id)))deny();checkPageChanges(projected,operation.workspace,scope);
 const unique=operation.workspace.uniqueIds;
 const next=applyWorkspacePatch(workspace,{id:changes.id,pages:changes.pages});
 if(unique)next.uniqueIds={...workspace.uniqueIds,...unique};
 return {workspace:next,result:operation.result,created:checkPageChanges(workspace,next,scope)};
}
