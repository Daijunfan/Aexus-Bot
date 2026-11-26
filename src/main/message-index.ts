import fs from 'node:fs'
import path from 'node:path'
import {DatabaseSync,type SQLInputValue,type StatementSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {APP_HOME} from '../shared/core-paths'
import type {MessengerMessage,MessagePreferences} from '../shared/messenger'

export type PublicMessage=Omit<MessengerMessage,'conversationTitle'|'preferences'>
export type MessageSource={id:string;version:string;read:()=>PublicMessage[]}

const directory=path.join(APP_HOME,'cache'),file=path.join(directory,'message-index.sqlite')
const INDEX_SCHEMA_VERSION=3
const CJK_CHAR_RE=/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/
const CJK_RUN_RE=/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g
const WORD_RUN_RE=/[a-z0-9_]+/g

/**
 * Hybrid tokenizer for CJK unigrams/bigrams + lowercase normalized Latin/digit words.
 * Enables sub-millisecond FTS5 index hits on high-frequency 1-char & 2-char Chinese queries
 * (e.g. "算力", "财报", "芯片", "周报") as well as case-insensitive English queries.
 */
export function tokenizeHybridSearchText(input:string):string{
 const lower=input.toLocaleLowerCase()
 const tokens:string[]=[]
 for(const match of lower.matchAll(CJK_RUN_RE)){
  const chars=Array.from(match[0])
  for(let i=0;i<chars.length;i++){
   tokens.push(chars[i])
   if(i+1<chars.length)tokens.push(chars[i]+chars[i+1])
  }
 }
 for(const match of lower.matchAll(WORD_RUN_RE)){
  tokens.push(match[0])
 }
 return tokens.join(' ')
}

/** Extract deterministic FTS5 query tokens for hybrid CJK/Latin candidate narrowing. */
export function buildHybridQueryTerms(queryLower:string):string[]{
 const terms:string[]=[]
 const seen=new Set<string>()
 const add=(token:string)=>{if(token&&!seen.has(token)){seen.add(token);terms.push(token)}}
 for(const match of queryLower.matchAll(CJK_RUN_RE)){
  const chars=Array.from(match[0])
  if(chars.length===1){
   add(chars[0])
  }else{
   for(let i=0;i+1<chars.length;i++)add(chars[i]+chars[i+1])
  }
 }
 return terms
}

const persistentSchema=`PRAGMA journal_mode=WAL;PRAGMA synchronous=NORMAL;PRAGMA temp_store=MEMORY;PRAGMA busy_timeout=3000;PRAGMA foreign_keys=ON;PRAGMA secure_delete=ON;
CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY,version TEXT NOT NULL,hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS messages(source TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,id TEXT NOT NULL,ordinal INTEGER NOT NULL,tie INTEGER NOT NULL,created INTEGER NOT NULL,author TEXT,media INTEGER NOT NULL,audio INTEGER NOT NULL,files INTEGER NOT NULL,links INTEGER NOT NULL,search TEXT NOT NULL,tokens TEXT NOT NULL,body TEXT NOT NULL,UNIQUE(source,id));
CREATE TABLE IF NOT EXISTS images(source TEXT NOT NULL,id TEXT NOT NULL,path TEXT NOT NULL,position INTEGER NOT NULL,PRIMARY KEY(source,id,path),FOREIGN KEY(source,id) REFERENCES messages(source,id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS messages_order ON messages(source,created DESC,tie);
CREATE VIRTUAL TABLE IF NOT EXISTS message_text_tok USING fts5(tokens,content='messages',content_rowid='rowid',tokenize='unicode61 remove_diacritics 2');
CREATE VIRTUAL TABLE IF NOT EXISTS message_text_tri USING fts5(search,content='messages',content_rowid='rowid',tokenize='trigram case_sensitive 0');
CREATE TRIGGER IF NOT EXISTS message_insert AFTER INSERT ON messages BEGIN
 INSERT INTO message_text_tok(rowid,tokens) VALUES(new.rowid,new.tokens);
 INSERT INTO message_text_tri(rowid,search) VALUES(new.rowid,new.search);
END;
CREATE TRIGGER IF NOT EXISTS message_delete AFTER DELETE ON messages BEGIN
 INSERT INTO message_text_tok(message_text_tok,rowid,tokens) VALUES('delete',old.rowid,old.tokens);
 INSERT INTO message_text_tri(message_text_tri,rowid,search) VALUES('delete',old.rowid,old.search);
END;
CREATE TRIGGER IF NOT EXISTS message_update AFTER UPDATE OF search,tokens ON messages WHEN new.search<>old.search OR new.tokens<>old.tokens BEGIN
 INSERT INTO message_text_tok(message_text_tok,rowid,tokens) VALUES('delete',old.rowid,old.tokens);
 INSERT INTO message_text_tri(message_text_tri,rowid,search) VALUES('delete',old.rowid,old.search);
 INSERT INTO message_text_tok(rowid,tokens) VALUES(new.rowid,new.tokens);
 INSERT INTO message_text_tri(rowid,search) VALUES(new.rowid,new.search);
END;
PRAGMA user_version=${INDEX_SCHEMA_VERSION};`

const tempSchema=`
CREATE TEMP TABLE IF NOT EXISTS allowed(source TEXT PRIMARY KEY,rank INTEGER NOT NULL);
CREATE TEMP TABLE IF NOT EXISTS preferences(key TEXT PRIMARY KEY,saved INTEGER NOT NULL,pinned INTEGER NOT NULL,hidden INTEGER NOT NULL);
CREATE TEMP TABLE IF NOT EXISTS ephemeral_sources(id TEXT PRIMARY KEY,version TEXT NOT NULL,hash TEXT NOT NULL);
CREATE TEMP TABLE IF NOT EXISTS ephemeral_messages(source TEXT NOT NULL,id TEXT NOT NULL,ordinal INTEGER NOT NULL,tie INTEGER NOT NULL,created INTEGER NOT NULL,author TEXT,media INTEGER NOT NULL,audio INTEGER NOT NULL,files INTEGER NOT NULL,links INTEGER NOT NULL,search TEXT NOT NULL,tokens TEXT NOT NULL,body TEXT NOT NULL,UNIQUE(source,id));
CREATE TEMP TABLE IF NOT EXISTS ephemeral_images(source TEXT NOT NULL,id TEXT NOT NULL,path TEXT NOT NULL,position INTEGER NOT NULL,PRIMARY KEY(source,id,path));
CREATE INDEX IF NOT EXISTS temp.ephemeral_messages_order ON ephemeral_messages(source,created DESC,tie);
`

/** Ephemeral channel feeds stay strictly in RAM TEMP tables so unsaved news never touches Mac disk. */
const isEphemeralSource=(id:string)=>id.startsWith('channel:')

let connection:DatabaseSync|undefined
let persistentMode=false
const statements=new Map<string,StatementSync>()
let scopeKey='',preferencesKey=''

function open(requirePersistent=false){
 if(connection&&(persistentMode||!requirePersistent))return connection
 if(connection&&!persistentMode&&requirePersistent){
  // Upgrade from ephemeral RAM-only connection to real persistent WAL on first durable source.
  const prev=connection
  connection=undefined;statements.clear();scopeKey='';preferencesKey=''
  prev.close()
 }
 if(requirePersistent||fs.existsSync(file)){
  fs.mkdirSync(directory,{recursive:true,mode:0o700})
  for(const target of [directory,file,file+'-wal',file+'-shm'])if(fs.existsSync(target)&&fs.lstatSync(target).isSymbolicLink())throw Error('Message index cannot use a symlink')
  const create=()=>new DatabaseSync(file)
  let db=create()
  try{
   const version=Number(db.prepare('PRAGMA user_version').get()!.user_version)
   if(version!==0&&version!==INDEX_SCHEMA_VERSION)throw Object.assign(Error('Obsolete message index'),{errcode:26})
   db.exec(persistentSchema)
  }catch(error){
   db.close()
   if(![11,26].includes((error as {errcode?:number}).errcode??0))throw error
   for(const suffix of ['','-wal','-shm'])fs.rmSync(file+suffix,{force:true})
   db=create()
   db.exec(persistentSchema)
  }
  db.exec(tempSchema)
  connection=db;persistentMode=true;return db
 }
 // Pure ephemeral channel-only session before any durable conversation is indexed: keep zero disk footprint.
 const db=new DatabaseSync(':memory:')
 db.exec('PRAGMA temp_store=MEMORY;')
 db.exec(persistentSchema)
 db.exec(tempSchema)
 connection=db;persistentMode=false;return db
}

function statement(sql:string,requirePersistent=false){
 const db=open(requirePersistent)
 let value=statements.get(sql)
 if(!value){value=db.prepare(sql);if(statements.size>=64)statements.delete(statements.keys().next().value!);statements.set(sql,value)}
 return value
}

function transaction<T>(work:()=>T,requirePersistent=false){
 const db=open(requirePersistent)
 db.exec('BEGIN')
 try{const value=work();db.exec('COMMIT');return value}catch(error){db.exec('ROLLBACK');throw error}
}

export function closeMessageIndex(){
 const conn=connection
 connection=undefined;persistentMode=false;statements.clear();scopeKey='';preferencesKey=''
 if(!conn)return
 try{conn.exec('PRAGMA wal_checkpoint(TRUNCATE)')}catch{}
 try{conn.close()}catch{}
}
export function messageIndexPath(){return file}

export function removeIndexedConversation(id:string){
 if(!connection&&!fs.existsSync(file))return
 try{
  if(isEphemeralSource(id)){
   if(!connection)return
   statement('DELETE FROM temp.ephemeral_sources WHERE id=?').run(id)
   statement('DELETE FROM temp.ephemeral_messages WHERE source=?').run(id)
   statement('DELETE FROM temp.ephemeral_images WHERE source=?').run(id)
  }else{
   statement('DELETE FROM sources WHERE id=?',true).run(id)
  }
 }catch(error){console.error('[Message index invalidation]',(error as Error).message)}
}

/** Only caller-authorized public projections enter the disposable, rebuildable index. */
export function syncMessageIndex(sources:MessageSource[],preferences:Record<string,MessagePreferences>){
 const hasDurable=sources.some(source=>!isEphemeralSource(source.id))
 if(hasDurable)open(true)
 for(const source of sources){
  const ephemeral=isEphemeralSource(source.id)
  const srcTable=ephemeral?'temp.ephemeral_sources':'sources'
  const msgTable=ephemeral?'temp.ephemeral_messages':'messages'
  const imgTable=ephemeral?'temp.ephemeral_images':'images'
  const previous=statement(`SELECT version,hash FROM ${srcTable} WHERE id=?`,!ephemeral).get(source.id)
  if(previous?.version===source.version)continue
  const rows=source.read(),body=JSON.stringify(rows),hash=createHash('sha256').update(body).digest('hex')
  transaction(()=>{
   statement(`INSERT INTO ${srcTable} VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,hash=excluded.hash`,!ephemeral).run(source.id,source.version,hash)
   if(previous?.hash===hash)return
   const order=new Map([...rows].sort((a,b)=>a.id.localeCompare(b.id)).map((row,index)=>[row.id,index]))
   const upsert=statement(`INSERT INTO ${msgTable}(source,id,ordinal,tie,created,author,media,audio,files,links,search,tokens,body) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(source,id) DO UPDATE SET ordinal=excluded.ordinal,tie=excluded.tie,created=excluded.created,author=excluded.author,media=excluded.media,audio=excluded.audio,files=excluded.files,links=excluded.links,search=excluded.search,tokens=excluded.tokens,body=excluded.body WHERE ${msgTable}.body<>excluded.body OR ${msgTable}.tie<>excluded.tie OR ${msgTable}.ordinal<>excluded.ordinal`,!ephemeral)
   rows.forEach((row,index)=>{
    const searchText=[row.text,...(row.files??[]).map(f=>f.name)].join(' ').toLocaleLowerCase()
    const tokenText=tokenizeHybridSearchText(searchText)
    const result=upsert.run(
     source.id,row.id,index,order.get(row.id)!,row.createdAt??0,row.authorIdentity?.kind??null,
     Number(!!row.images.length||!!row.files?.some(f=>f.mimeType.startsWith('video/'))),
     Number(!!row.files?.some(f=>f.mimeType.startsWith('audio/'))),
     Number(!!row.files?.length),
     Number(/https?:\/\/\S+/i.test(row.text)),
     searchText,tokenText,JSON.stringify(row),
    )
    if(Number(result.changes)){
     statement(`DELETE FROM ${imgTable} WHERE source=? AND id=?`,!ephemeral).run(source.id,row.id)
     ;[...new Set(row.images)].forEach((image,position)=>statement(`INSERT INTO ${imgTable} VALUES(?,?,?,?)`,!ephemeral).run(source.id,row.id,image,position))
    }
   })
   const keepIds=JSON.stringify(rows.map(row=>row.id))
   statement(`DELETE FROM ${msgTable} WHERE source=? AND id NOT IN (SELECT value FROM json_each(?))`,!ephemeral).run(source.id,keepIds)
   if(ephemeral){
    statement(`DELETE FROM ${imgTable} WHERE source=? AND id NOT IN (SELECT value FROM json_each(?))`).run(source.id,keepIds)
   }
  },!ephemeral)
 }
 setMessageScope(sources.map(source=>source.id),preferences)
}

export function indexVersions(ids:string[]):Record<string,string>{
 const durableIds=ids.filter(id=>!isEphemeralSource(id))
 const ephemeralIds=ids.filter(isEphemeralSource)
 const out:Record<string,string>={}
 if(durableIds.length){
  open(true)
  for(const row of statement('SELECT id,version FROM sources WHERE id IN (SELECT value FROM json_each(?))',true).all(JSON.stringify(durableIds))){
   out[String(row.id)]=String(row.version)
  }
 }
 if(ephemeralIds.length&&connection){
  for(const row of statement('SELECT id,version FROM temp.ephemeral_sources WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(ephemeralIds))){
   out[String(row.id)]=String(row.version)
  }
 }
 return out
}

export function setMessageScope(ids:string[],preferences:Record<string,MessagePreferences>){
 const hasDurable=ids.some(id=>!isEphemeralSource(id))
 if(hasDurable)open(true)
 const scope=JSON.stringify([...ids].sort((a,b)=>a.localeCompare(b))),prefs=JSON.stringify(preferences)
 if(scope!==scopeKey)transaction(()=>{open(hasDurable).exec('DELETE FROM temp.allowed');const add=statement('INSERT INTO temp.allowed VALUES(?,?)',hasDurable);(JSON.parse(scope) as string[]).forEach((id,index)=>add.run(id,index));scopeKey=scope},hasDurable)
 if(prefs!==preferencesKey)transaction(()=>{open(hasDurable).exec('DELETE FROM temp.preferences');const add=statement('INSERT INTO temp.preferences VALUES(?,?,?,?)',hasDurable);for(const [key,value] of Object.entries(preferences))if(value.saved||value.pinned||value.hidden)add.run(key,Number(!!value.saved),Number(!!value.pinned),Number(!!value.hidden));preferencesKey=prefs},hasDurable)
}

function searchFilter(query:string,author:string,filter:string,extra:{topicId?:string;authorId?:string;from?:number;to?:number}={},usePersistentFts=true){
 const where=['COALESCE(p.hidden,0)=0'],values:SQLInputValue[]=[]
 const needle=query.toLocaleLowerCase()
 if(needle){
  if(usePersistentFts&&!needle.includes('\0')){
   const cjkTerms=buildHybridQueryTerms(needle)
   if(cjkTerms.length>0){
    // CJK 1-char, 2-char ("算力", "财报", "芯片", "周报"), and 3+ char phrases hit message_text_tok FTS5 directly.
    const ftsExpr=cjkTerms.map(t=>'"'+t.replaceAll('"','""')+'"').join(' AND ')
    where.push('m.rowid IN (SELECT rowid FROM message_text_tok WHERE message_text_tok MATCH ?)')
    values.push(ftsExpr)
   }
   // Pure non-CJK or mixed >=3-char substrings also narrow via case-insensitive trigram FTS5.
   if(!CJK_CHAR_RE.test(needle)&&Array.from(needle).length>=3){
    where.push('m.rowid IN (SELECT rowid FROM message_text_tri WHERE message_text_tri MATCH ?)')
    values.push('"'+needle.replaceAll('"','""')+'"')
   }
  }
  where.push('instr(m.search,?)>0');values.push(needle)
 }
 if(extra.topicId!==undefined){where.push("COALESCE(json_extract(m.body,'$.topicId'),'general')=?");values.push(extra.topicId)}
 if(extra.authorId!==undefined){where.push("CASE WHEN m.author='operator' THEN 'operator' ELSE json_extract(m.body,'$.authorIdentity.employeeId') END=?");values.push(extra.authorId)}
 if(extra.from!==undefined){where.push('m.created>=?');values.push(extra.from)}
 if(extra.to!==undefined){where.push('m.created<=?');values.push(extra.to)}
 if(author!=='all'){where.push('m.author=?');values.push(author==='you'?'operator':'agent')}
 if(filter==='pinned')where.push("(p.pinned=1 OR json_extract(m.body,'$.pinnedAt') IS NOT NULL)")
 else if(filter==='saved')where.push('p.saved=1')
 else if(filter!=='all')where.push('m.'+({media:'media',audio:'audio',files:'files',links:'links'} as Record<string,string>)[filter]+'=1')
 return {where,values}
}

function hasEphemeralAllowed():boolean{
 if(!connection)return false
 return !!statement("SELECT 1 FROM temp.allowed WHERE source LIKE 'channel:%' LIMIT 1").get()
}

export function searchMessageIndex(options:{query:string;author:string;filter:string;offset:number;limit:number;topicId?:string;authorId?:string;from?:number;to?:number}){
 const {query,author,filter,offset,limit}=options
 if(!hasEphemeralAllowed()){
  const {where,values}=searchFilter(query,author,filter,options,true)
  const from=' FROM messages m JOIN temp.allowed a ON a.source=m.source LEFT JOIN temp.preferences p ON p.key=m.source||\'/\'||m.id WHERE '+where.join(' AND ')
  const total=Number(statement('SELECT count(*) AS n'+from).get(...values)!.n)
  const rows=statement('SELECT m.body'+from+' ORDER BY m.created DESC,a.rank,m.tie LIMIT ? OFFSET ?').all(...values,limit,offset).map(row=>JSON.parse(row.body as string) as PublicMessage)
  return {rows,total}
 }
 // Combined persistent + ephemeral query when channel:* sources are included in scope.
 const pFilter=searchFilter(query,author,filter,options,true)
 const eFilter=searchFilter(query,author,filter,options,false)
 const unionSql=`WITH combined AS (
  SELECT m.body,m.created,a.rank,m.tie FROM messages m JOIN temp.allowed a ON a.source=m.source LEFT JOIN temp.preferences p ON p.key=m.source||'/'||m.id WHERE ${pFilter.where.join(' AND ')}
  UNION ALL
  SELECT m.body,m.created,a.rank,m.tie FROM temp.ephemeral_messages m JOIN temp.allowed a ON a.source=m.source LEFT JOIN temp.preferences p ON p.key=m.source||'/'||m.id WHERE ${eFilter.where.join(' AND ')}
 ) `
 const allValues=[...pFilter.values,...eFilter.values]
 const total=Number(statement(unionSql+'SELECT count(*) AS n FROM combined').get(...allValues)!.n)
 const rows=statement(unionSql+'SELECT body FROM combined ORDER BY created DESC,rank,tie LIMIT ? OFFSET ?').all(...allValues,limit,offset).map(row=>JSON.parse(row.body as string) as PublicMessage)
 return {rows,total}
}

type ImageCursor={conversation:string;messageId:string;path:string}
export function galleryMessageIndex(options:{topicId?:string;authorId?:string;from?:number;to?:number;conversation?:string;anchor?:ImageCursor;through?:ImageCursor;order:string;direction:string;query:string;author:string;limit:number}){
 const {conversation,anchor,through,order,direction,query,author,limit}=options
 const baseOrder=conversation?'m.ordinal,i.position':'m.created,a.rank DESC,m.tie DESC,i.position'
 const base='WITH base AS (SELECT m.rowid AS rowid,m.source,m.id,m.created,a.rank,m.tie,i.path,i.position AS imagePosition,row_number() OVER (ORDER BY '+baseOrder+')-1 AS ordinal FROM images i JOIN messages m ON m.source=i.source AND m.id=i.id JOIN temp.allowed a ON a.source=m.source) '
 const find=(cursor:ImageCursor)=>statement(base+'SELECT * FROM base WHERE source=? AND id=? AND path=?').get(cursor.conversation,cursor.messageId,cursor.path)
 const boundary=through?find(through):statement(base+'SELECT * FROM base ORDER BY ordinal DESC LIMIT 1').get()
 if(through&&!boundary)throw Error('Gallery boundary is unavailable; refresh the gallery')
 const tail=boundary?{conversation:String(boundary.source),messageId:String(boundary.id),path:String(boundary.path)}:null
 const end=Number(boundary?.ordinal??-1),sorted=order==='newest'?'created DESC,rank,tie,imagePosition':'ordinal'
 const bounded=base.trimEnd()+', bounded AS (SELECT *,row_number() OVER (ORDER BY '+sorted+')-1 AS position FROM base WHERE ordinal<=?) '
 const target=anchor?statement(bounded+'SELECT position FROM bounded WHERE source=? AND id=? AND path=?').get(end,anchor.conversation,anchor.messageId,anchor.path):undefined
 if(anchor&&!target)throw Error('Unknown gallery image cursor')
 const at=Number(target?.position??-1),{where,values}=searchFilter(query,author,'all',options,true)
 const visible=bounded.trimEnd()+', visible AS (SELECT b.*,row_number() OVER (ORDER BY b.position)-1 AS visibleIndex FROM bounded b JOIN messages m ON m.rowid=b.rowid LEFT JOIN temp.preferences p ON p.key=m.source||\'/\'||m.id WHERE '+where.join(' AND ')+') '
 const totals=statement(visible+'SELECT count(*) AS total,COALESCE(SUM(position<?),0) AS preceding,MAX(CASE WHEN position=? THEN visibleIndex END) AS selected FROM visible').get(end,...values,at,at)!
 const total=Number(totals.total),preceding=Number(totals.preceding),selected=totals.selected===null?-1:Number(totals.selected)
 if(direction==='around'&&selected<0)throw Error('Image is unavailable or hidden')
 const offset=direction==='around'?Math.max(0,Math.min(selected-Math.floor(limit/2),total-limit)):direction==='last'?Math.max(0,total-limit):direction==='before'?Math.max(0,preceding-limit):direction==='after'?preceding+(selected>=0?1:0):0
 const count=direction==='before'?Math.min(limit,preceding-offset):limit
 const rows=statement(visible+'SELECT v.source,v.id,v.path,m.body FROM visible v JOIN messages m ON m.rowid=v.rowid ORDER BY v.position LIMIT ? OFFSET ?').all(end,...values,count,offset)
 return {images:rows.map(row=>({message:JSON.parse(row.body as string) as PublicMessage,path:String(row.path)})),offset,total,index:direction==='around'?selected-offset:direction==='before'||direction==='last'?Math.max(0,rows.length-1):0,through:tail}
}
