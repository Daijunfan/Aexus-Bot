import fs from 'node:fs/promises'
import path from 'node:path'
import {parentPort,workerData} from 'node:worker_threads'
import {DatabaseSync} from 'node:sqlite'
import type {AssetOwner,AssetHost} from '../shared/asset-schema'
import {assetFileKind,assetNodeId} from '../shared/asset-presentation'
import {assetIndexQuery} from './asset-index-query'
import {directoryPath,migrationLink} from './directory-aliases'

type Root={host?:AssetHost;id:string;root:string;remote?:boolean;readOnly?:boolean;key:string;owner:AssetOwner;members?:Record<string,string>;memberOwners?:Record<string,AssetOwner>}
type Binding={source:Root;prefix:string}
// Skip heavyweight build/tooling trees during indexing. They are reproduced by
// package managers and can contain hundreds of thousands of entries per
// workspace; user-authored folders remain fully indexed.
const SKIP_DIRECTORIES=new Set(['.git','.aexus-bot','.margin-reader','.mininotion','node_modules','.venv','venv','__pycache__','target','.next','.cache','Pods','.gradle'])
const db=new DatabaseSync(workerData.file)
db.exec(`PRAGMA journal_mode=WAL;PRAGMA synchronous=NORMAL;PRAGMA temp_store=MEMORY;PRAGMA cache_size=-16000;CREATE TABLE IF NOT EXISTS files(root TEXT,path TEXT,name TEXT,bytes INTEGER,modified REAL,hidden INTEGER,owner TEXT,PRIMARY KEY(root,path));CREATE INDEX IF NOT EXISTS files_name ON files(name);CREATE TABLE IF NOT EXISTS directories(root TEXT,path TEXT,files INTEGER,visibleFiles INTEGER,folders INTEGER,visibleFolders INTEGER,PRIMARY KEY(root,path));`)
if(!(db.prepare('PRAGMA table_info(files)').all() as any[]).some(column=>column.name==='kind'))db.exec("ALTER TABLE files ADD COLUMN kind TEXT NOT NULL DEFAULT 'other'")
db.exec('CREATE TABLE IF NOT EXISTS library_folders(root TEXT,path TEXT,name TEXT,bytes INTEGER,modified REAL,hidden INTEGER,owner TEXT,kind TEXT,PRIMARY KEY(root,path));')
const insertFolder=db.prepare('INSERT OR REPLACE INTO library_folders VALUES(?,?,?,?,?,?,?,?)')
const selectDirectory=db.prepare('SELECT * FROM directories WHERE root=? AND path=?')
let roots:Root[]=[],sources:Root[]=[],rootsByKey=new Map<string,Root[]>(),sourceById=new Map<string,Root>(),bindings=new Map<string,Binding>(),generation=0,indexing=false,errors:string[]=[]
const insert=db.prepare('INSERT OR REPLACE INTO files(root,path,name,bytes,modified,hidden,owner,kind) VALUES(?,?,?,?,?,?,?,?)'),directory=db.prepare('INSERT OR REPLACE INTO directories VALUES(?,?,?,?,?,?)')
const selectRootFiles=db.prepare('SELECT path FROM files WHERE root=?')
const selectRootDirectories=db.prepare('SELECT path FROM directories WHERE root=?')
const selectRootFolders=db.prepare('SELECT path FROM library_folders WHERE root=?')
const deleteFileByKey=db.prepare('DELETE FROM files WHERE root=? AND path=?')
const deleteDirectoryByKey=db.prepare('DELETE FROM directories WHERE root=? AND path=?')
const deleteFolderByKey=db.prepare('DELETE FROM library_folders WHERE root=? AND path=?')
// Batch writes into explicit transactions: one fsync per commit instead of one
// per INSERT. The local scan commits and re-begins every 500 files.
let transactionOpen=false
const beginTransaction=()=>{if(!transactionOpen){db.exec('BEGIN');transactionOpen=true}}
const commitTransaction=()=>{if(transactionOpen){db.exec('COMMIT');transactionOpen=false}}
const rollbackTransaction=()=>{if(transactionOpen){try{db.exec('ROLLBACK')}catch{}transactionOpen=false}}
const relative=(root:string,file:string)=>path.posix.relative(root.replaceAll('\\','/'),file.replaceAll('\\','/'))
const covers=(a:Root,b:Root)=>a.key===b.key&&(a.root===b.root||b.root.startsWith(a.root.replace(/\/$/,'')+'/'))
const owner=(root:Root,value:string)=>{
 const full=root.root.replace(/\/$/,'')+'/'+value
 const candidates=rootsByKey.get(root.key)??[]
 const matched=candidates.find(candidate=>full===candidate.root||full.startsWith(candidate.root.replace(/\/$/,'')+'/'))??root
 const member=matched.memberOwners?.[relative(matched.root,full).split('/')[0]]
 return member??matched.owner
}
async function scan(root:Root,token:number){
 let inserted=0
 const seenFiles=new Set<string>(),seenDirs=new Set<string>()
 beginTransaction()
 const walk=async(value:string,hidden:boolean):Promise<[number,number]>=>{
  if(token!==generation)return [0,0]
  seenDirs.add(value)
  const filename=path.join(root.root,value);let entries
  try{entries=await fs.readdir(filename,{withFileTypes:true})}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')errors.push(root.owner.label+': '+(error as Error).message);directory.run(root.id,value,0,0,0,0);return [0,0]}
  let count=0,visible=0,folders=0,visibleFolders=0
  for(const entry of entries){
   if(token!==generation)return [0,0]
   if(SKIP_DIRECTORIES.has(entry.name)||entry.name.startsWith('.agents-transfer-')||entry.isSymbolicLink())continue
   const child=[value,entry.name].filter(Boolean).join('/'),privateEntry=hidden||entry.name.startsWith('.')
   if(entry.isDirectory()){const [all,shown]=await walk(child,privateEntry);count+=all;visible+=shown;folders+=Number(all>0);visibleFolders+=Number(shown>0)}
   else if(entry.isFile()){try{const stat=await fs.lstat(path.join(root.root,child));seenFiles.add(child);insert.run(root.id,child,entry.name,stat.size,stat.mtimeMs,Number(privateEntry),JSON.stringify(owner(root,child)),assetFileKind(entry.name));count++;if(!privateEntry)visible++;if(++inserted>=500){inserted=0;commitTransaction();beginTransaction()}}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')errors.push(root.owner.label+': '+(error as Error).message)}}
  }
  directory.run(root.id,value,count,visible,folders,visibleFolders);if(value){const st=await fs.stat(filename);insertFolder.run(root.id,value,path.basename(value),0,st.mtimeMs,Number(hidden),JSON.stringify(owner(root,value)),'folder')}return [count,visible]
 }
 await walk('',false)
 if(token===generation){
  for(const row of selectRootFiles.all(root.id) as Array<{path:string}>)if(!seenFiles.has(row.path))deleteFileByKey.run(root.id,row.path)
  for(const row of selectRootDirectories.all(root.id) as Array<{path:string}>)if(!seenDirs.has(row.path))deleteDirectoryByKey.run(root.id,row.path)
  for(const row of selectRootFolders.all(root.id) as Array<{path:string}>)if(!seenDirs.has(row.path))deleteFolderByKey.run(root.id,row.path)
 }
 commitTransaction()
}
function stats(id:string,value='',hidden=false){const binding=bindings.get(id);if(!binding)return {};const prefix=[binding.prefix,value==='.'?'':value].filter(Boolean).join('/'),row=selectDirectory.get(binding.source.id,prefix) as any;return row&&row.files!==null?{fileCount:hidden?row.files:row.visibleFiles,nonemptyFolders:hidden?row.folders:row.visibleFolders}:{}}
parentPort!.on('message',async({id,operation,args})=>{
 try{
  let result:unknown
  if(operation==='configure'){
   roots=args.roots;sources=[];rootsByKey=new Map();sourceById=new Map();bindings=new Map();errors=[];const token=++generation
   for(const root of [...roots].sort((a,b)=>b.root.length-a.root.length)){const list=rootsByKey.get(root.key)??[];list.push(root);rootsByKey.set(root.key,list)}
   for(const root of [...roots].sort((a,b)=>a.root.length-b.root.length)){let source=sources.find(source=>covers(source,root));if(!source){source=root;sources.push(root);sourceById.set(root.id,root)}bindings.set(root.id,{source,prefix:relative(source.root,root.root)})}
   beginTransaction()
   try{
    const activeSourceIds=new Set(sources.map(source=>source.id))
    for(const table of ['files','directories','library_folders']){
     const existingRoots=db.prepare(`SELECT DISTINCT root FROM ${table}`).all() as Array<{root:string}>
     for(const row of existingRoots)if(!activeSourceIds.has(row.root))db.prepare(`DELETE FROM ${table} WHERE root=?`).run(row.root)
    }
    commitTransaction()
   }catch(error){rollbackTransaction();throw error}
   indexing=true;parentPort!.postMessage({id,result:{indexing:true,remoteSources:sources.filter(root=>root.remote).map(root=>root.id)}})
   const localSources=sources.filter(root=>!root.remote)
   setImmediate(()=>{
    void (async()=>{
     try{
      for(const root of localSources){if(token!==generation)return;await scan(root,token)}
     }catch(error){
      rollbackTransaction();errors.push((error as Error).message)
     }finally{
      if(token===generation){indexing=false;parentPort!.postMessage({event:'complete',errors})}
     }
    })()
   })
   return
  }else if(operation==='status')result={indexing,errors}
  else if(operation==='stats')result=args.nodes.map((node:any)=>{if(args.filters?.employee||args.filters?.conversation){const {where,values}=assetIndexQuery({...args.filters,hidden:args.hidden,scopes:[{id:node.location.asset,path:node.location.path}]},sources,bindings),row=db.prepare('SELECT COUNT(*) AS count FROM files'+where).get(...values) as any;return {...node,fileCount:row.count,nonemptyFolders:undefined}}return {...node,...stats(node.location.asset,node.location.path,args.hidden)}})
  else if(operation==='children'){
   const root=roots.find(root=>root.id===args.root);if(!root||root.remote)throw Error('Unknown local asset workspace')
   const base=await fs.realpath(root.root),folder=await fs.realpath(path.resolve(base,directoryPath(base,args.path??'.'))),part=path.relative(base,folder)
   if(part==='..'||part.startsWith('..'+path.sep)||path.isAbsolute(part))throw Error('Asset path is outside its workspace')
   let entries=(await fs.readdir(folder,{withFileTypes:true})).filter(entry=>(args.hidden||!entry.name.startsWith('.'))&&(args.hidden||!migrationLink(base,path.relative(base,path.join(folder,entry.name))))&&!['.aexus-bot','.margin-reader','.mininotion'].includes(entry.name)&&!entry.name.startsWith('.agents-transfer-')&&!args.exclude?.includes(path.relative(base,path.join(folder,entry.name)).split(path.sep).join('/'))).sort((a,b)=>Number(b.isDirectory())-Number(a.isDirectory())||a.name.localeCompare(b.name))
   let preloadedStats:Map<string,import('node:fs').Stats|undefined>|undefined
   if(args.sort==='modified'||args.sort==='size'){preloadedStats=new Map(await Promise.all(entries.map(async e=>[e.name,await fs.lstat(path.join(folder,e.name)).catch(()=>undefined)] as const)));entries.sort((a,b)=>Number(b.isDirectory())-Number(a.isDirectory())||(args.sort==='modified'?(preloadedStats!.get(b.name)?.mtimeMs??0)-(preloadedStats!.get(a.name)?.mtimeMs??0):(preloadedStats!.get(b.name)?.size??0)-(preloadedStats!.get(a.name)?.size??0))||a.name.localeCompare(b.name))}
   const selected=entries.slice(args.offset??0,(args.offset??0)+(args.limit??500))
   const page=(await Promise.all(selected.map(async entry=>{const file=path.join(folder,entry.name);try{const stat=preloadedStats?.get(entry.name)??await fs.lstat(file);return {name:entry.name,path:path.relative(base,file).split(path.sep).join('/'),directory:entry.isDirectory(),symlink:entry.isSymbolicLink(),bytes:stat.size,modifiedAt:stat.mtimeMs}}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error}}))).filter(Boolean)
   result={entries:page,total:entries.length,nextOffset:(args.offset??0)+selected.length<entries.length?(args.offset??0)+selected.length:null}
  }
  else if(operation==='remote'){
   const binding=bindings.get(args.root);if(!binding)throw Error('Remote workspace changed')
   beginTransaction()
   try{
    for(const entry of args.entries)if(!entry.symlink)insert.run(binding.source.id,[binding.prefix,entry.path].filter(Boolean).join('/'),entry.name,entry.bytes,entry.modifiedAt,Number(entry.path.split('/').some((part:string)=>part.startsWith('.'))),JSON.stringify(owner(binding.source,entry.path)),assetFileKind(entry.name))
    for(const row of args.directories??[]){const part=[binding.prefix,row.path].filter(Boolean).join('/');directory.run(binding.source.id,part,row.files,row.visibleFiles,row.folders,row.visibleFolders);if(part)insertFolder.run(binding.source.id,part,part.split('/').at(-1)!,0,0,Number(part.split('/').some((p:string)=>p.startsWith('.'))),JSON.stringify(owner(binding.source,part)),'folder')}
    commitTransaction()
   }catch(error){rollbackTransaction();throw error}
   result={indexed:args.entries.length}
  }else if(operation==='search'){
   const table=args.folders?'(SELECT * FROM files UNION ALL SELECT * FROM library_folders)':'files', {where,values,order}=assetIndexQuery(args,sources,bindings),total=(db.prepare('SELECT COUNT(*) AS count FROM '+table+where).get(...values) as any).count
   const entries=(db.prepare('SELECT * FROM '+table+where+' ORDER BY '+order+' LIMIT ? OFFSET ?').all(...values,args.limit??100,args.offset??0) as any[]).map(row=>{
    const source=sourceById.get(row.root)??sources.find(root=>root.id===row.root)!,full=source.root.replace(/\/$/,'')+'/'+row.path
    const candidates=rootsByKey.get(source.key)??[]
    const target=candidates.find(root=>full===root.root||full.startsWith(root.root.replace(/\/$/,'')+'/'))??source,value=relative(target.root,full)
    return {_orderKey:[row.name.replace(/[A-Z]/g,(char:string)=>char.toLowerCase()),row.root,row.path],id:assetNodeId(target.id,value),name:row.name,kind:row.kind,directory:row.kind==='folder',host:target.host,locked:!!target.readOnly||row.kind==='folder'&&(!value||Object.hasOwn(target.members??{},value)),readOnly:!!target.readOnly,storage:source.remote?'remote':'local',bytes:row.bytes,modifiedAt:row.modified,owner:JSON.parse(row.owner),location:{asset:target.id,path:value}}
   })
   result={entries,total,offset:args.offset??0,indexing,errors}
  }else throw Error('Unknown asset index operation')
  parentPort!.postMessage({id,result})
 }catch(error){parentPort!.postMessage({id,error:(error as Error).message})}
})
