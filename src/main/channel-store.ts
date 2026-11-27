import fs from 'node:fs'
import path from 'node:path'
import {DatabaseSync,type SQLInputValue,type StatementSync} from 'node:sqlite'
import {APP_HOME} from '../shared/protocol'
import {memoryChannelDatabase,metadataMutation,metadataTransaction,closeChannelPersistence} from './channel-persistence'
import type {ChannelEvent,ChannelPost,ChannelMedia,ChannelDocument} from '../shared/channels'
import {withoutSummaryHeading} from '../shared/channel-filter'
export const directory=path.join(APP_HOME,'channels'),mediaDirectory=path.join(directory,'media')
export type Row=Record<string,any>
export const archiveSources=new Map<string,Row>(),archiveAvatars=new Map<string,{sha256:string;name:string;mimeType:string;bytes:number}>()
let connection:DatabaseSync|undefined,emit:(event:ChannelEvent)=>void=()=>{}
const statementCache=new Map<string,StatementSync>()
function stmt(sql:string):StatementSync{
 const memory=db()
 let cached=statementCache.get(sql)
 if(!cached){
  cached=memory.prepare(sql)
  if(statementCache.size>=160)statementCache.delete(statementCache.keys().next().value!)
  statementCache.set(sql,cached)
 }
 return cached
}
export function setChannelStoreEmitter(handler:typeof emit){emit=handler}
export function closeChannelStore(){closeChannelPersistence(connection);statementCache.clear();connection?.close();connection=undefined;emit=()=>{}}
export function db(){
 if(connection)return connection
 fs.mkdirSync(mediaDirectory,{recursive:true,mode:0o700});const file=path.join(directory,'channels.sqlite');connection=new DatabaseSync(file);fs.chmodSync(file,0o600)
 connection.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;
 CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 INSERT OR IGNORE INTO metadata VALUES('revision','0'),('settings','{"enabled":false,"host":"127.0.0.1","port":5152}');
 INSERT OR IGNORE INTO metadata SELECT 'config_revision',value FROM metadata WHERE key='revision';
 CREATE TABLE IF NOT EXISTS channels(id TEXT PRIMARY KEY,name TEXT NOT NULL,kind TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,admin_ids TEXT NOT NULL DEFAULT '[]',revision INTEGER NOT NULL DEFAULT 1);
 CREATE TABLE IF NOT EXISTS channel_read_access(channel_id TEXT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,employee_ids TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS channel_aliases(alias TEXT PRIMARY KEY,channel_id TEXT NOT NULL REFERENCES channels(id));
 CREATE TABLE IF NOT EXISTS channel_post_rules(id TEXT PRIMARY KEY,channel_id TEXT NOT NULL,employee_id TEXT NOT NULL,data TEXT NOT NULL,UNIQUE(channel_id,employee_id));
 CREATE TABLE IF NOT EXISTS channel_post_events(post_id TEXT PRIMARY KEY,channel_id TEXT NOT NULL,created_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS channel_post_batches(id TEXT PRIMARY KEY,rule_id TEXT NOT NULL,channel_id TEXT NOT NULL,employee_id TEXT NOT NULL,data TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS channel_post_batches_scope ON channel_post_batches(channel_id,employee_id);
 CREATE INDEX IF NOT EXISTS channel_post_batches_pending ON channel_post_batches(json_extract(data,'$.state'));
 CREATE TABLE IF NOT EXISTS channel_message_triggers(message_id TEXT PRIMARY KEY REFERENCES channel_messages(id),metadata TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS conversation_downloads(id TEXT PRIMARY KEY,request_key TEXT NOT NULL UNIQUE,data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS channel_membership(channel_id TEXT PRIMARY KEY REFERENCES channels(id),owner_id TEXT,member_ids TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS conversation_audit(id INTEGER PRIMARY KEY AUTOINCREMENT,conversation TEXT NOT NULL,actor TEXT NOT NULL,action TEXT NOT NULL,details TEXT NOT NULL,created_at INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS conversation_audit_scope ON conversation_audit(conversation,id);
 CREATE TABLE IF NOT EXISTS channel_conversation_controls(channel_id TEXT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,mutes TEXT NOT NULL DEFAULT '{}',silent INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY,plugin TEXT NOT NULL,target_id TEXT NOT NULL,locator TEXT NOT NULL,name TEXT NOT NULL,enabled INTEGER NOT NULL,poll_seconds INTEGER NOT NULL,channel_id TEXT NOT NULL REFERENCES channels(id),created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(plugin,target_id));
 CREATE INDEX IF NOT EXISTS sources_channel ON sources(channel_id);
 CREATE TABLE IF NOT EXISTS posts(id TEXT PRIMARY KEY,source_id TEXT NOT NULL REFERENCES sources(id),external_id TEXT NOT NULL,state TEXT NOT NULL,title TEXT,body TEXT,url TEXT,author_name TEXT,author_url TEXT,avatar_media_id TEXT,published_at INTEGER NOT NULL,received_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,saved_at INTEGER,content_hash TEXT NOT NULL,payload_hash TEXT NOT NULL,media_ids TEXT NOT NULL DEFAULT '[]',forget_at INTEGER,UNIQUE(source_id,external_id));
 CREATE INDEX IF NOT EXISTS posts_source_time ON posts(source_id,published_at DESC,id DESC);
 CREATE INDEX IF NOT EXISTS posts_time ON posts(state,published_at DESC,id DESC);
 CREATE INDEX IF NOT EXISTS posts_expiry ON posts(state,expires_at);
 CREATE TABLE IF NOT EXISTS media(id TEXT PRIMARY KEY,post_id TEXT NOT NULL,source_id TEXT NOT NULL REFERENCES sources(id),media_key TEXT NOT NULL,name TEXT NOT NULL,mime_type TEXT NOT NULL,bytes INTEGER NOT NULL,sha256 TEXT NOT NULL,file TEXT NOT NULL,expires_at INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS media_post ON media(post_id);
 CREATE TABLE IF NOT EXISTS collectors(id TEXT PRIMARY KEY,name TEXT NOT NULL,token_hash TEXT NOT NULL UNIQUE,source_ids TEXT NOT NULL,created_at INTEGER NOT NULL,revoked_at INTEGER);
 CREATE TABLE IF NOT EXISTS source_avatars(source_id TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,name TEXT NOT NULL,mime_type TEXT NOT NULL,data BLOB NOT NULL,sha256 TEXT NOT NULL,updated_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS channel_messages(id TEXT PRIMARY KEY,channel_id TEXT NOT NULL REFERENCES channels(id),sequence INTEGER NOT NULL,created_at INTEGER NOT NULL,author TEXT NOT NULL,author_name TEXT NOT NULL,text TEXT NOT NULL,kind TEXT NOT NULL,mentions TEXT NOT NULL,reply_to TEXT,request_id TEXT,acknowledgment_of TEXT,client_message_id TEXT NOT NULL,fingerprint TEXT NOT NULL,UNIQUE(channel_id,sequence));
 CREATE TABLE IF NOT EXISTS channel_message_notices(message_id TEXT PRIMARY KEY REFERENCES channel_messages(id) ON DELETE CASCADE,metadata TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS channel_message_attachments(message_id TEXT PRIMARY KEY REFERENCES channel_messages(id) ON DELETE CASCADE,attachments TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS channel_messages_time ON channel_messages(channel_id,sequence);
 CREATE INDEX IF NOT EXISTS channel_messages_created ON channel_messages(channel_id,created_at DESC,id DESC);
 CREATE TABLE IF NOT EXISTS channel_deliveries(channel_id TEXT NOT NULL REFERENCES channels(id),entry_id TEXT NOT NULL,kind TEXT NOT NULL,employee_id TEXT NOT NULL,mode TEXT NOT NULL,status TEXT NOT NULL,session_id TEXT,queue_id TEXT,task_id TEXT,error TEXT,delivered_at INTEGER,read_at INTEGER,ack_message_id TEXT,PRIMARY KEY(channel_id,entry_id,employee_id));
 CREATE TABLE IF NOT EXISTS channel_user_reads(entry_id TEXT PRIMARY KEY,read_at INTEGER);
 CREATE TABLE IF NOT EXISTS channel_engines(channel_id TEXT PRIMARY KEY REFERENCES channels(id),config TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS channel_source_owners(source_id TEXT PRIMARY KEY REFERENCES sources(id),employee_id TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS channel_avatars(channel_id TEXT PRIMARY KEY REFERENCES channels(id),name TEXT NOT NULL,mime_type TEXT NOT NULL,data BLOB NOT NULL,sha256 TEXT NOT NULL,updated_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS collector_activity(collector_id TEXT PRIMARY KEY REFERENCES collectors(id),last_seen_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS collector_sync(collector_id TEXT PRIMARY KEY REFERENCES collectors(id) ON DELETE CASCADE,delivered_revision INTEGER NOT NULL,applied_revision INTEGER,applied_at INTEGER);
`)
 const columns=new Set((connection.prepare('PRAGMA table_info(channels)').all() as {name:string}[]).map(row=>row.name));if(!columns.has('admin_ids'))connection.exec("ALTER TABLE channels ADD COLUMN admin_ids TEXT NOT NULL DEFAULT '[]'");if(!columns.has('revision'))connection.exec('ALTER TABLE channels ADD COLUMN revision INTEGER NOT NULL DEFAULT 1');
 // Existing content has unknown user-reading history, not fabricated timestamps or retroactive unread.
 if(!one("SELECT 1 FROM metadata WHERE key='user_reads_initialized'"))transaction(()=>{
  run("INSERT OR IGNORE INTO channel_user_reads SELECT id,NULL FROM posts WHERE state='active' AND (saved_at IS NOT NULL OR expires_at>?)",Date.now())
  run("INSERT OR IGNORE INTO channel_user_reads SELECT id,NULL FROM channel_messages WHERE json_extract(author,'$.kind')='agent'")
  run("INSERT INTO metadata VALUES('user_reads_initialized','1')")
 })
 const postColumns=new Set((connection.prepare('PRAGMA table_info(posts)').all() as {name:string}[]).map(row=>row.name));if(!postColumns.has('remote_files'))connection.exec("ALTER TABLE posts ADD COLUMN remote_files TEXT NOT NULL DEFAULT '[]'");if(!postColumns.has('telegram'))connection.exec('ALTER TABLE posts ADD COLUMN telegram TEXT');
 connection.exec('CREATE TABLE IF NOT EXISTS channel_file_imports(post_id TEXT NOT NULL,file_id TEXT NOT NULL,sha256 TEXT NOT NULL,path TEXT NOT NULL,saved_at INTEGER NOT NULL,PRIMARY KEY(post_id,file_id))');
 connection=memoryChannelDatabase(connection)
 connection.exec('UPDATE posts SET expires_at=9007199254740991 WHERE state=\'active\';UPDATE media SET expires_at=9007199254740991;')
 connection.exec('DELETE FROM content_dirty')
 return connection
}
export const one=(sql:string,...values:SQLInputValue[])=>stmt(sql).get(...values) as Row|undefined
export const all=(sql:string,...values:SQLInputValue[])=>stmt(sql).all(...values) as Row[]
export const canonicalChannelId=(id:string)=>String(one('SELECT channel_id FROM channel_aliases WHERE alias=?',id)?.channel_id??id)
export const run=(sql:string,...values:SQLInputValue[])=>{const memory=db(),result=stmt(sql).run(...values);metadataMutation(memory,sql);return result}
export const revision=(key='revision')=>Number(one('SELECT value FROM metadata WHERE key=?',key)!.value)
export function transaction<T>(work:()=>T):T{return metadataTransaction(db(),work)}
export function changed(kind:ChannelEvent['kind'],details:Omit<ChannelEvent,'kind'|'revision'>={}){run("UPDATE metadata SET value=CAST(value AS INTEGER)+1 WHERE key='revision'");const content=['posts','messages','reads','avatars','source-order'].includes(kind);if(!content)run("UPDATE metadata SET value=CAST(value AS INTEGER)+1 WHERE key='config_revision'");emit({kind,revision:revision(content?'revision':'config_revision'),...details})}

const channelFailure=(message:string,code:string,status:number)=>Object.assign(Error(message),{code,status})
const channelKey=(id:unknown)=>{if(typeof id!=='string'||!id.trim()||id!==id.trim())throw Error('Provide a valid post ID');return id}
export function channelMedia(row:Row):ChannelMedia{return {id:row.id,name:row.name,mimeType:row.mime_type,bytes:row.bytes,sha256:row.sha256}}
export function projectChannelDocuments(row:Row){
 return (JSON.parse(row.remote_files??'[]') as ChannelDocument[]).map(file=>{const saved=one('SELECT path FROM channel_file_imports WHERE post_id=? AND file_id=? AND sha256=?',row.id,file.id,file.sha256??'');return {...file,...(saved&&fs.existsSync(saved.path)?{savedPath:path.basename(saved.path)}:{})}})
}
function assembleChannelPost(row:Row,documents:ChannelDocument[],files:Row[],avatarSha256?:string):ChannelPost{
 const source=row.plugin==='youtube'?{...row,title:withoutSummaryHeading(row.title??''),body:withoutSummaryHeading(row.body??'')}:row
 return {...(source.telegram?{telegram:JSON.parse(source.telegram)}:{}),...(documents.length?{files:documents}:{}),...(avatarSha256?{sourceAvatar:{sourceId:source.source_id,sha256:avatarSha256}}:{}),id:source.id,sourceId:source.source_id,externalId:source.external_id,channelId:source.channel_id,sourceName:source.source_name,plugin:source.plugin,title:source.title,body:source.body,...(source.url?{url:source.url}:{}),...(source.author_name?{authorName:source.author_name}:{}),...(source.author_url?{authorUrl:source.author_url}:{}),...(source.avatar_media_id?{avatarMediaId:source.avatar_media_id}:{}),publishedAt:source.published_at,receivedAt:source.received_at,updatedAt:source.updated_at,expiresAt:source.expires_at,contentHash:source.content_hash,saved:source.saved_at!==null,...(source.saved_at!==null?{savedAt:source.saved_at}:{}),media:files.map(channelMedia)}
}
export function projectChannelPost(row:Row):ChannelPost{
 const documents=projectChannelDocuments(row)
 const ids=JSON.parse(row.media_ids) as string[]
 let files:Row[]=[]
 if(ids.length===1){const single=one('SELECT * FROM media WHERE id=? AND post_id=?',ids[0],row.id);if(single)files=[single]}
 else if(ids.length>1){const byId=new Map(all('SELECT * FROM media WHERE post_id=?',row.id).map(item=>[String(item.id),item]));files=ids.map(id=>byId.get(id)).filter((value):value is Row=>!!value)}
 const avatar=one('SELECT sha256 FROM source_avatars WHERE source_id=?',row.source_id)??archiveAvatars.get(row.source_id)
 return assembleChannelPost(row,documents,files,avatar?.sha256)
}
export function projectChannelPosts(rows:Row[]):ChannelPost[]{
 if(!rows.length)return []
 if(rows.length===1)return [projectChannelPost(rows[0])]
 const mediaPostIds:string[]=[],filePostIds:string[]=[],sourceIds=new Set<string>()
 const parsedMediaIds=new Map<string,string[]>(),parsedDocs=new Map<string,ChannelDocument[]>()
 for(const row of rows){
  sourceIds.add(String(row.source_id))
  const ids=row.media_ids&&row.media_ids!=='[]'?(JSON.parse(row.media_ids) as string[]):[]
  parsedMediaIds.set(row.id,ids)
  if(ids.length)mediaPostIds.push(row.id)
  const docs=row.remote_files&&row.remote_files!=='[]'?(JSON.parse(row.remote_files) as ChannelDocument[]):[]
  parsedDocs.set(row.id,docs)
  if(docs.length)filePostIds.push(row.id)
 }
 const mediaByPost=new Map<string,Map<string,Row>>()
 if(mediaPostIds.length){
  for(const item of all('SELECT * FROM media WHERE post_id IN (SELECT value FROM json_each(?))',JSON.stringify(mediaPostIds))){
   let map=mediaByPost.get(item.post_id)
   if(!map){map=new Map();mediaByPost.set(item.post_id,map)}
   map.set(String(item.id),item)
  }
 }
 const importsByKey=new Map<string,string>()
 if(filePostIds.length){
  for(const item of all('SELECT post_id,file_id,sha256,path FROM channel_file_imports WHERE post_id IN (SELECT value FROM json_each(?))',JSON.stringify(filePostIds))){
   importsByKey.set(`${item.post_id}\n${item.file_id}\n${item.sha256}`,String(item.path))
  }
 }
 const avatars=new Map<string,string>()
 for(const item of all('SELECT source_id,sha256 FROM source_avatars WHERE source_id IN (SELECT value FROM json_each(?))',JSON.stringify([...sourceIds]))){
  avatars.set(String(item.source_id),String(item.sha256))
 }
 const existsCache=new Map<string,boolean>()
 const fileExists=(target:string)=>{let ok=existsCache.get(target);if(ok===undefined){ok=fs.existsSync(target);existsCache.set(target,ok)}return ok}
 return rows.map(row=>{
  const docs=(parsedDocs.get(row.id)??[]).map(file=>{const savedPath=importsByKey.get(`${row.id}\n${file.id}\n${file.sha256??''}`);return {...file,...(savedPath&&fileExists(savedPath)?{savedPath:path.basename(savedPath)}:{})}})
  const ids=parsedMediaIds.get(row.id)??[],postMedia=mediaByPost.get(row.id)
  const files=postMedia?ids.map(id=>postMedia.get(id)).filter((value):value is Row=>!!value):[]
  const avatarSha256=avatars.get(String(row.source_id))??archiveAvatars.get(row.source_id)?.sha256
  return assembleChannelPost(row,docs,files,avatarSha256)
 })
}
export const postSelect='SELECT p.*,s.channel_id,s.name AS source_name,s.plugin FROM posts p JOIN sources s ON s.id=p.source_id'
export function liveChannelPost(id:unknown){const row=one(postSelect+' WHERE p.id=?',channelKey(id));if(!row)throw channelFailure('Unknown news item','POST_NOT_FOUND',404);if(row.state!=='active'||row.saved_at===null&&row.expires_at<=Date.now())throw channelFailure('This news item was deleted or expired','POST_GONE',410);return row}
