import type {SQLInputValue} from 'node:sqlite'
import {authorize,isAppAdministrator,requestContext} from './authorization'
import {canReadChannel} from './channel-access'
import {readChannelIdentity,getChannelMessage} from './channel-discussion'
import {all,one,postSelect,projectChannelPosts,getLatestSynthesesByPostIds,canonicalChannelId,type Row} from './channel-store'
import {
 isChannelSocialPlugin,
 type ChannelConvergedTimeline,
 type ChannelConvergedTimelineEntry,
 type ChannelConvergedTimelineQuery,
 type ChannelPost,
 type ChannelPulseSummary,
 type ChannelSocialPlugin,
 type ChannelTimeline,
 type ChannelTimelineEntry,
} from '../shared/channels'

const news="SELECT p.id,p.published_at AS time,'news' AS kind FROM posts p JOIN sources s ON s.id=p.source_id WHERE s.channel_id=? AND p.state='active' AND (p.saved_at IS NOT NULL OR p.expires_at>?)"
const messages="SELECT id,created_at AS time,'message' AS kind FROM channel_messages WHERE channel_id=?"
const key=(value:unknown,label:string)=>{if(typeof value!=='string'||!value||value!==value.trim())throw Error('Provide a valid '+label);return value}

/** Current shared content only: reading never acknowledges, replays or copies news. */
export function channelTimeline(args:Record<string,any>):ChannelTimeline{
 authorize('channel.timeline')
 for(const name of Object.keys(args))if(args[name]!==undefined&&!['id','limit','cursor','beforeEntry','kind'].includes(name))throw Error('Unknown channel timeline field: '+name)
 const channel=readChannelIdentity(args.id,true),limit=args.limit===undefined?20:args.limit,kind=args.kind===undefined?'all':args.kind,now=Date.now()
 if(!Number.isInteger(limit)||limit<1||limit>100)throw Error('Timeline limit must be 1–100')
 if(!['all','news','message'].includes(kind))throw Error('Timeline kind must be all, news or message')
 const beforeEntry=args.beforeEntry===undefined?null:key(args.beforeEntry,'timeline entry ID')
 const where:string[]=[],values:Array<string|number>=kind==='news'?[channel.id,now]:kind==='message'?[channel.id]:[channel.id,now,channel.id]
 const earlier=(time:number,id:string)=>{where.push('(time<? OR (time=? AND id COLLATE BINARY<?))');values.push(time,time,id)}
 if(beforeEntry!==null){
  const anchor=one('SELECT id,time FROM ('+news+' UNION ALL '+messages+') WHERE id=?',channel.id,now,channel.id,beforeEntry)
  if(!anchor)throw Error('Timeline entry is unavailable in this channel')
  earlier(anchor.time,anchor.id)
 }
 if(args.cursor!==undefined){
  let cursor:any
  try{if(typeof args.cursor!=='string'||!args.cursor||!/^[A-Za-z0-9_-]+$/.test(args.cursor))throw Error();cursor=JSON.parse(Buffer.from(args.cursor,'base64url').toString())}catch{throw Error('Invalid channel timeline cursor')}
  if(!Array.isArray(cursor)||cursor.length!==6||cursor[0]!==1||cursor[1]!==channel.id||cursor[2]!==kind||cursor[3]!==beforeEntry||!Number.isSafeInteger(cursor[4])||cursor[4]<0||typeof cursor[5]!=='string'||!cursor[5]||cursor[5]!==cursor[5].trim())throw Error('Channel timeline cursor does not match this request')
  earlier(cursor[4],cursor[5])
 }
 const selection=kind==='news'?news:kind==='message'?messages:news+' UNION ALL '+messages
 const rows=all('SELECT id,time,kind FROM ('+selection+')'+(where.length?' WHERE '+where.join(' AND '):'')+' ORDER BY time DESC,id COLLATE BINARY DESC LIMIT ?',...values,limit+1),page=rows.slice(0,limit),last=page.at(-1)
 const ordered=page.reverse()
 const newsIds=ordered.filter(row=>row.kind!=='message').map(row=>String(row.id))
 const postsById=new Map<string,ChannelPost>()
 if(newsIds.length){
  const rawRows=all(postSelect+' WHERE p.id IN (SELECT value FROM json_each(?))',JSON.stringify(newsIds))
  const rawById=new Map<string,Row>(rawRows.map(row=>[String(row.id),row]))
  const orderedRaw=newsIds.map(id=>rawById.get(id)).filter((row):row is Row=>!!row)
  for(const post of projectChannelPosts(orderedRaw))postsById.set(post.id,post)
 }
 const entries:ChannelTimelineEntry[]=ordered.map(row=>{
  if(row.kind==='message')return {kind:'message',id:row.id,time:row.time,message:getChannelMessage(channel.id,row.id)}
  const {saved:_saved,savedAt:_savedAt,...post}=postsById.get(String(row.id))!
  return {kind:'news',id:row.id,time:row.time,post}
 })
 return {entries,nextCursor:rows.length>limit&&last?Buffer.from(JSON.stringify([1,channel.id,kind,beforeEntry,last.time,last.id])).toString('base64url'):null,order:'chronological'}
}

const PULSE_STOP_WORDS=new Set([
 'the','and','for','that','this','with','from','have','will','your','about','what','when','where','which','their','there','into','more','just','been','also','than','then','some','only','over','after','before','they','them','were','here','how','why','who','are','was','has','had','not','but','can','all','out','new','now','one','two','get','got','use','via','http','https','www','com','org','net','news','post','video','update','today',
 '的','了','在','是','我','有','和','就','不','人','都','一','一个','上','也','很','到','说','要','去','你','会','着','没有','看','好','自己','这','那','我们','他们','可以','如何','什么','为什么','最新','发布','今天','消息',
])

function extractTopics(title:string,body:string):string[]{
 const text=(title||'')+' '+(body||'').slice(0,220)
 const found=new Set<string>()
 // Hashtags (high signal)
 for(const m of text.matchAll(/#([\p{L}\p{N}_-]{2,28})/gu)){
  const token=m[1].trim()
  if(token&&!PULSE_STOP_WORDS.has(token.toLowerCase()))found.add(token)
 }
 // Significant Latin/alphanumeric words / acronyms (e.g. OpenAI, DeepSeek, GPT-5, NVDA)
 for(const m of text.matchAll(/\b([A-Za-z][A-Za-z0-9._-]{2,24})\b/g)){
  const raw=m[1]
  const low=raw.toLowerCase()
  if(PULSE_STOP_WORDS.has(low)||/^\d+$/.test(raw))continue
  found.add(raw)
 }
 // CJK phrases (2-4 chars) from title only to keep noise low
 for(const m of (title||'').matchAll(/[\p{Script=Han}]{2,4}/gu)){
  const token=m[0]
  if(!PULSE_STOP_WORDS.has(token))found.add(token)
 }
 return [...found]
}

function computePulse24h(channelIds:string[],now:number):ChannelPulseSummary{
 const since=now-24*60*60*1000
 const byPlugin:Partial<Record<ChannelSocialPlugin,number>>={}
 if(!channelIds.length){
  return {windowHours:24,totalPosts24h:0,byPlugin,hotTopics:[]}
 }
 const rows=all(
  `SELECT p.id,p.title,p.body,s.plugin
   FROM posts p
   JOIN sources s ON s.id=p.source_id
   WHERE s.enabled=1
     AND s.channel_id IN (SELECT value FROM json_each(?))
     AND p.state='active'
     AND (p.saved_at IS NOT NULL OR p.expires_at>?)
     AND p.published_at>=?
   ORDER BY p.published_at DESC,p.id DESC
   LIMIT 2000`,
  JSON.stringify(channelIds),
  now,
  since
 )
 const topicBuckets=new Map<string,{label:string;count:number;plugins:Set<ChannelSocialPlugin>;postIds:string[]}>()
 for(const row of rows){
  const plugin=String(row.plugin)
  const socialPlugin=isChannelSocialPlugin(plugin)?plugin:null
  if(socialPlugin)byPlugin[socialPlugin]=(byPlugin[socialPlugin]??0)+1
  const topics=extractTopics(String(row.title??''),String(row.body??''))
  const seenInPost=new Set<string>()
  for(const topic of topics){
   const norm=topic.toLowerCase()
   if(seenInPost.has(norm))continue
   seenInPost.add(norm)
   let bucket=topicBuckets.get(norm)
   if(!bucket){
    bucket={label:topic,count:0,plugins:new Set(),postIds:[]}
    topicBuckets.set(norm,bucket)
   }
   bucket.count++
   if(socialPlugin)bucket.plugins.add(socialPlugin)
   if(bucket.postIds.length<20)bucket.postIds.push(String(row.id))
  }
 }
 const candidates=[...topicBuckets.values()]
  .filter(b=>b.count>=2||b.plugins.size>=2)
  .map(b=>({
   topic:b.label,
   count:b.count,
   plugins:[...b.plugins],
   postIds:b.postIds,
   multiSource:b.plugins.size>=2,
  }))
  .sort((a,b)=>Number(b.multiSource)-Number(a.multiSource)||b.count-a.count||a.topic.localeCompare(b.topic))
  .slice(0,8)
 return {
  windowHours:24,
  totalPosts24h:rows.length,
  byPlugin,
  hotTopics:candidates,
 }
}

/** Converged cross-channel timeline with filters, attached latest syntheses, and 24h pulse summary. */
export function convergedTimeline(query:ChannelConvergedTimelineQuery={}):ChannelConvergedTimeline{
 authorize('channel.convergedTimeline')
 for(const name of Object.keys(query as Record<string,unknown>)){
  if((query as Record<string,unknown>)[name]!==undefined&&!['limit','before','unreadOnly','plugins','hasAttachments','channelIds'].includes(name)){
   throw Error('Unknown converged timeline field: '+name)
  }
 }
 const limit=query.limit===undefined?30:query.limit
 if(!Number.isInteger(limit)||limit<1||limit>100)throw Error('Converged timeline limit must be 1–100')
 const now=Date.now()
 const principal=requestContext().principal
 const admin=isAppAdministrator(principal)
 const allChannels=all('SELECT id,name FROM channels WHERE id NOT IN (SELECT alias FROM channel_aliases)')
 const channelNames=new Map<string,string>()
 const visibleChannelIds:string[]=[]
 for(const ch of allChannels){
  const cid=String(ch.id)
  if(admin||canReadChannel(cid,principal)){
   channelNames.set(cid,String(ch.name))
   visibleChannelIds.push(cid)
  }
 }
 let scopedChannelIds=visibleChannelIds
 if(query.channelIds!==undefined){
  if(!Array.isArray(query.channelIds)||query.channelIds.some(id=>typeof id!=='string'||!id.trim()))throw Error('Invalid channelIds filter')
  const requested=new Set(query.channelIds.map(id=>canonicalChannelId(id.trim())))
  scopedChannelIds=visibleChannelIds.filter(cid=>requested.has(cid))
 }
 if(!scopedChannelIds.length){
  return {entries:[],nextCursor:null,total:0,unreadTotal:0,pulse:{windowHours:24,totalPosts24h:0,byPlugin:{},hotTopics:[]}}
 }
 const baseWhere:string[]=[
  's.enabled=1',
  's.channel_id IN (SELECT value FROM json_each(?))',
  "p.state='active'",
  '(p.saved_at IS NOT NULL OR p.expires_at>?)',
 ]
 const baseValues:SQLInputValue[]=[JSON.stringify(scopedChannelIds),now]
 if(query.plugins!==undefined){
  if(!Array.isArray(query.plugins)||query.plugins.some(p=>!isChannelSocialPlugin(p)))throw Error('Invalid plugins filter')
  if(!query.plugins.length){
   return {entries:[],nextCursor:null,total:0,unreadTotal:0,pulse:computePulse24h(scopedChannelIds,now)}
  }
  baseWhere.push('s.plugin IN (SELECT value FROM json_each(?))')
  baseValues.push(JSON.stringify(query.plugins))
 }
 if(query.hasAttachments){
  baseWhere.push("(json_array_length(p.media_ids)>0 OR json_array_length(COALESCE(p.remote_files,'[]'))>0)")
 }
 const filterWhere=[...baseWhere]
 const filterValues=[...baseValues]
 if(query.unreadOnly){
  filterWhere.push('r.entry_id IS NULL')
 }
 const statsRow=one(
  `SELECT
    COUNT(*) AS total,
    COALESCE(SUM(CASE WHEN r.entry_id IS NULL THEN 1 ELSE 0 END),0) AS unread_total
   FROM posts p
   JOIN sources s ON s.id=p.source_id
   LEFT JOIN channel_user_reads r ON r.entry_id=p.id
   WHERE ${filterWhere.join(' AND ')}`,
  ...filterValues
 )
 const total=Number(statsRow?.total??0)
 const unreadTotal=Number(statsRow?.unread_total??0)

 const pageWhere=[...filterWhere]
 const pageValues=[...filterValues]
 if(query.before!==undefined){
  if(typeof query.before!=='string'||!query.before.trim())throw Error('Invalid converged timeline cursor')
  let parsedCursor:[number,string]|null=null
  try{
   if(/^[A-Za-z0-9_-]+$/.test(query.before)){
    const decoded=JSON.parse(Buffer.from(query.before,'base64url').toString())
    if(Array.isArray(decoded)&&decoded.length===2&&Number.isSafeInteger(decoded[0])&&typeof decoded[1]==='string'){
     parsedCursor=[decoded[0],decoded[1]]
    }
   }
  }catch{}
  if(parsedCursor){
   pageWhere.push('(p.published_at<? OR (p.published_at=? AND p.id<?))')
   pageValues.push(parsedCursor[0],parsedCursor[0],parsedCursor[1])
  }else{
   const ts=Number(query.before)
   if(Number.isSafeInteger(ts)&&ts>=0){
    pageWhere.push('p.published_at<?')
    pageValues.push(ts)
   }else{
    throw Error('Invalid converged timeline cursor')
   }
  }
 }
 const rawRows=all(
  `SELECT p.*,s.channel_id,s.name AS source_name,s.plugin,(r.entry_id IS NULL) AS is_unread
   FROM posts p
   JOIN sources s ON s.id=p.source_id
   LEFT JOIN channel_user_reads r ON r.entry_id=p.id
   WHERE ${pageWhere.join(' AND ')}
   ORDER BY p.published_at DESC,p.id DESC
   LIMIT ?`,
  ...pageValues,
  limit+1
 )
 const pageRows=rawRows.slice(0,limit)
 const last=pageRows.at(-1)
 const projected=projectChannelPosts(pageRows)
 const unreadById=new Map<string,boolean>(pageRows.map(row=>[String(row.id),Boolean(row.is_unread)]))
 const synthesesByPostId=getLatestSynthesesByPostIds(projected.map(post=>post.id))
 const entries:ChannelConvergedTimelineEntry[]=projected.map(post=>{
  const synthesis=synthesesByPostId.get(post.id)
  return {
   ...post,
   channelName:channelNames.get(post.channelId)??post.channelId,
   unread:unreadById.get(post.id)??false,
   ...(synthesis?{synthesis}:{}),
  }
 })
 const nextCursor=rawRows.length>limit&&last
  ?Buffer.from(JSON.stringify([Number(last.published_at),String(last.id)])).toString('base64url')
  :null
 return {
  entries,
  nextCursor,
  total,
  unreadTotal,
  pulse:computePulse24h(scopedChannelIds,now),
 }
}
