import {AppSelect} from './AppSelect'
import {GroupTopicSettings} from './GroupTopicSettings'
import {useEffect,useMemo,useRef,useState,type CSSProperties} from 'react'
import type {ChatGroupView} from '../../../shared/chat-groups'
import type {Store} from '../../../shared/types'
import {GROUP_COLORS,groupDetails,type GroupDetails,type GroupColor,type GroupTopic} from '../../../shared/group-collaboration'
import {api} from '../api'
import {translate as t,useI18n} from '../i18n'
import {onPluginFlush} from '../plugins'
import {useBeforeUnloadGuard} from './useBeforeUnloadGuard'
import {useMessenger} from './useMessenger'
import {GroupAvatar} from './GroupAvatar'
import {EmployeePortrait} from './EmployeePortrait'
import {Icon} from './Icon'
import {MessageWorkspace,MessageWorkspaceNav} from './MessageWorkspace'
import {pushEntityToMission} from '../chat/saveToMission'
import '../styles/group-hub.css'

type Info={id:string;name:string;details:GroupDetails;canManage:boolean;memberCount:number;messageCount:number;topicCount:number}
const colors:Record<GroupColor,string>={violet:'Violet',ocean:'Ocean',teal:'Teal',rose:'Rose',amber:'Amber',coral:'Coral',iris:'Iris',forest:'Forest'}

export function GroupHub({group,store,onClose,onManage,onPrivate,onTopic}:{group:ChatGroupView;store:Store;onClose:()=>void;onManage:()=>void;onPrivate:(id:string)=>void;onTopic:(id:string)=>void|Promise<void>}){
 useI18n()
 const messenger=useMessenger()!,[info,setInfo]=useState<Info|null>(null),[topics,setTopics]=useState<GroupTopic[]>([]),[topicSettings,setTopicSettings]=useState<GroupTopic|null>(null),[tab,setTab]=useState<'overview'|'members'|'topics'>('overview'),[query,setQuery]=useState(''),[editing,setEditing]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[discard,setDiscard]=useState(false),[name,setName]=useState(group.name),[description,setDescription]=useState(''),[color,setColor]=useState<GroupColor>(groupDetails(group.details,group.id).color),[topicName,setTopicName]=useState(''),[missionPinned,setMissionPinned]=useState(false)
 const [counts,setCounts]=useState<Record<string,number>>({}),dirty=useRef(false),inFlight=useRef(false),version=useRef(1),alive=useRef(true),topicDraft=useRef(''),topicAttempt=useRef({signature:'',id:crypto.randomUUID()})
 const sessionById=useMemo(()=>new Map(store.sessions.map(card=>[card.id,card])),[store.sessions])
 topicDraft.current=topicName
 useBeforeUnloadGuard(()=>dirty.current||!!topicDraft.current.trim()||inFlight.current)
 const reload=async()=>{const [next,list]=await Promise.all([api.call<Info>('chat.details',{id:group.id}),api.call<GroupTopic[]>('chat.topic-list',{id:group.id,includeArchived:true})]);if(!alive.current)return;setInfo(next);setTopics(list);if(!dirty.current){setName(next.name);setDescription(next.details.description);setColor(next.details.color);version.current=next.details.revision}}
 useEffect(()=>{alive.current=true;void reload().catch(cause=>setError(cause.message));const off=api.onEvent(event=>{if(event.channel==='chat:changed'&&event.payload.id===group.id&&!inFlight.current)void reload().catch(cause=>setError(cause.message))});return()=>{alive.current=false;off()}},[group.id])
 useEffect(()=>onPluginFlush(async()=>{if(dirty.current||topicDraft.current.trim()||inFlight.current){setError('Save or discard group changes before leaving.');throw Error('Save or discard group changes before leaving.')}}),[])
 useEffect(()=>{let active=true;void Promise.all(['media','audio','files','links','pinned'].map(async filter=>{const value=filter==='files'?await api.call<{total:number}>('conversation.files',{conversation:'group:'+group.id,limit:1}):await api.call<{total:number}>('messenger.search',{conversation:'group:'+group.id,filter,limit:1});return [filter,value.total] as const})).then(rows=>{if(active)setCounts(Object.fromEntries(rows))}).catch(cause=>{if(active)setError(cause.message)});return()=>{active=false}},[group.id])
 useEffect(()=>{if(!missionPinned)return;const timer=setTimeout(()=>setMissionPinned(false),2200);return()=>clearTimeout(timer)},[missionPinned])
 const pendingExit=useRef<(()=>void)|null>(null)
 const exit=(action:()=>void|Promise<void>)=>{if(inFlight.current||busy)return;const run=()=>{void Promise.resolve().then(action).catch(cause=>setError(cause.message))};if(dirty.current||topicDraft.current.trim()){pendingExit.current=run;setDiscard(true)}else run()}
 const close=()=>exit(onClose)
 const save=async()=>{if(inFlight.current)return;inFlight.current=true;setBusy(true);setError('');try{await api.call('chat.details-update',{id:group.id,patch:{name:name.trim(),description:description.trim(),color},expectedRevision:version.current});dirty.current=false;setEditing(false);await reload()}catch(cause){setError((cause as Error).message)}finally{inFlight.current=false;setBusy(false)}}
 const createTopic=async()=>{if(!topicName.trim()||inFlight.current)return;inFlight.current=true;setBusy(true);setError('');try{const signature=JSON.stringify([topicName.trim(),color]);if(topicAttempt.current.signature!==signature)topicAttempt.current={signature,id:crypto.randomUUID()};await api.call('chat.topic-create',{id:group.id,name:topicName.trim(),color,clientRequestId:topicAttempt.current.id});setTopicName('');topicAttempt.current={signature:'',id:crypto.randomUUID()};await reload()}catch(cause){setError((cause as Error).message)}finally{inFlight.current=false;setBusy(false)}}
 const pinGroupToMission=async()=>{
  if(busy)return
  const currentTitle=info?.name??group.name
  const summary=(info?.details.description?.trim()||t('A shared space for context, decisions, and useful work.'))+'\n'+t('{0} members',[info?.memberCount??group.members.length])+' · '+t('{0} messages',[info?.messageCount??0])
  try{
   await pushEntityToMission({
    title:currentTitle,
    snippet:summary,
    sourceRef:{kind:'chat',conversation:'group:'+group.id,title:currentTitle}
   })
   if(alive.current)setMissionPinned(true)
  }catch(cause){
   if(alive.current)setError((cause as Error).message)
  }
 }
 const normalizedQuery=query.toLocaleLowerCase()
 const members=group.members.filter(member=>!normalizedQuery||[member.title,info?.details.memberTags[member.id]].join(' ').toLocaleLowerCase().includes(normalizedQuery)).sort((a,b)=>({owner:0,admin:1,member:2}[a.conversationRole??'member']-{owner:0,admin:1,member:2}[b.conversationRole??'member'])||a.title.localeCompare(b.title))
 const content=(filter:'media'|'audio'|'files'|'links'|'pinned')=>exit(()=>{onClose();messenger.setLibrary({conversation:'group:'+group.id,filter})})
 const footerNode=editing?<><button type="button" disabled={busy} onClick={()=>{dirty.current=false;setEditing(false);void reload()}}>{t('Cancel')}</button><button className="primary" type="submit" form={'group-profile-'+group.id} disabled={busy||!name.trim()}>{t(busy?'Saving…':'Save changes')}</button></>:info?.canManage?<button className="primary" disabled={busy} onClick={()=>exit(()=>{onClose();onManage()})}><Icon name="settings-gear"/>{t('Group settings')}</button>:undefined
 return <MessageWorkspace className="group-hub" title={info?.name??group.name} label={t('Group info')} subtitle={t('{0} members',[info?.memberCount??group.members.length])+' · '+t('{0} messages',[info?.messageCount??0])} icon={<GroupAvatar group={{...group,details:{...groupDetails(group.details,group.id),color}}} store={store}/>} style={{'--group-accent':GROUP_COLORS[color]} as CSSProperties} closeLabel={t('Close group info')} onClose={()=>discard?setDiscard(false):close()} busy={busy} dirty={dirty.current||!!topicName.trim()} actions={!editing&&<button type="button" className="hub-flow-btn group-mission-pin-btn" data-done={missionPinned?'true':undefined} disabled={busy} aria-label={t('Pin to Mission')} title={t('Pin to Mission')} onClick={()=>void pinGroupToMission()}><Icon name={missionPinned?'check':'checklist'}/><span>{t(missionPinned?'Pinned':'Pin to Mission')}</span></button>} navigation={<MessageWorkspaceNav className="group-hub-tabs" label={t('Group sections')} value={tab} disabled={editing||!!topicSettings||busy||discard} items={[{id:'overview',label:t('Overview'),icon:'organization'},{id:'members',label:t('Members'),icon:'person',count:group.members.length},{id:'topics',label:t('Topics'),icon:'comment-discussion',count:topics.length||undefined}]} onChange={id=>setTab(id as typeof tab)}/>} footer={footerNode}>
   {discard&&<div className="group-hub-discard" role="alert"><p>{t('Discard unsaved group changes?')}</p><button onClick={()=>setDiscard(false)}>{t('Keep editing')}</button><button onClick={()=>{dirty.current=false;topicDraft.current='';setTopicName('');setDiscard(false);const action=pendingExit.current;pendingExit.current=null;action?.()}}>{t('Discard changes')}</button></div>}

   {error&&<p className="group-hub-error" role="alert">{t(error)}<button disabled={busy} onClick={()=>void reload().catch(cause=>setError(cause.message))}>{t('Reload')}</button></p>}
   <div className="group-hub-body" inert={discard}>
    {tab==='overview'&&(editing?<form id={'group-profile-'+group.id} className="group-profile-form" onSubmit={event=>{event.preventDefault();void save()}}>
     <label>{t('Group name')}<input aria-label={t('Group name')} autoFocus value={name} maxLength={80} onChange={event=>{dirty.current=true;setName(event.target.value)}} disabled={busy}/></label>
     <label>{t('About this group')}<textarea aria-label={t('About this group')} rows={4} value={description} maxLength={1200} onChange={event=>{dirty.current=true;setDescription(event.target.value)}} disabled={busy} placeholder={t('Purpose, shared context, and how this group works')}/><small>{description.length} / 1200</small></label>
     <fieldset className="group-color-picker"><legend>{t('Group color')}</legend>{Object.entries(GROUP_COLORS).map(([id,hex])=><button type="button" key={id} aria-label={t(colors[id as GroupColor])} aria-pressed={color===id} title={t(colors[id as GroupColor])} style={{'--swatch':hex} as CSSProperties} disabled={busy} onClick={()=>{dirty.current=true;setColor(id as GroupColor)}}><span>{color===id&&<Icon name="check"/>}</span><small>{t(colors[id as GroupColor])}</small></button>)}</fieldset>

    </form>:<>
     <section className="group-about-card"><header><span><Icon name="info"/>{t('About this group')}</span>{info?.canManage&&<button onClick={()=>setEditing(true)}><Icon name="edit"/>{t('Edit')}</button>}</header><p>{info?.details.description||t('A shared space for context, decisions, and useful work.')}</p></section>
     <section className="group-personal-notifications"><span><Icon name="bell"/><strong>{t('Notify me')}</strong><small>{t('Your preference for this group')}</small></span><AppSelect aria-label={t('Group notifications')} value={messenger.state.conversations['group:'+group.id]?.notifications??'all'} disabled={busy} onChange={event=>{setBusy(true);void messenger.conversations(['group:'+group.id],{notifications:event.target.value as 'all'|'direct'|'off'}).then(ok=>{if(!ok)setError('Could not save notification preference')}).finally(()=>setBusy(false))}}><option value="all">{t('All messages')}</option><option value="direct">{t('Replies and questions')}</option><option value="off">{t('Off')}</option></AppSelect></section>
     <div className="group-content-grid">{[['media','Shared media','file-media'],['files','Shared files','folder-opened'],['links','Shared links','link'],['audio','Shared audio','unmute'],['pinned','Pinned messages','pinned']].map(([id,label,icon])=><button key={id} data-content={id} onClick={()=>content(id as Parameters<typeof content>[0])}><span><Icon name={icon}/></span><strong>{counts[id]??'—'}</strong><small>{t(label)}</small><Icon name="chevron-right"/></button>)}</div>
     <section className="group-people-preview"><header><strong>{t('People in this group')}</strong><button onClick={()=>setTab('members')}>{t('View all')}<Icon name="arrow-right"/></button></header><div>{group.members.slice(0,8).map(member=>{const card=sessionById.get(member.id);return <button key={member.id} title={member.title} onClick={()=>exit(()=>{onClose();onPrivate(member.id)})}><EmployeePortrait employeeId={member.id} avatar={card?.avatar} color={card?.color}/><span>{member.title}</span></button>})}</div></section>
    </>)}
    {tab==='members'&&<><label className="group-hub-search"><Icon name="search"/><input value={query} onChange={event=>setQuery(event.target.value)} aria-label={t('Search group members')} placeholder={t('Search names or member tags')}/></label><div className="group-hub-members">{members.map(member=>{const card=sessionById.get(member.id);return <button key={member.id} onClick={()=>exit(()=>{onClose();onPrivate(member.id)})}><EmployeePortrait employeeId={member.id} avatar={card?.avatar} color={card?.color}/><span><strong>{member.title}{info?.details.memberTags[member.id]&&<em>{info.details.memberTags[member.id]}</em>}</strong><small>{t(member.engine)}</small></span><b data-role={member.conversationRole}>{t(member.conversationRole==='owner'?'Group owner':member.conversationRole==='admin'?'Admin':'Member')}</b><Icon name="chevron-right"/></button>})}{!members.length&&<p className="group-hub-empty">{t('No matching members.')}</p>}</div></>}
    {tab==='topics'&&(topicSettings?<GroupTopicSettings groupId={group.id} topic={topicSettings} onClose={()=>setTopicSettings(null)} onSaved={reload} onDirty={value=>{dirty.current=value}} onBusy={setBusy}/>:<>{topics.length<=1&&<p className="group-section-description">{t('Keep discussions focused. Each topic keeps its own messages and context.')}</p>}<div className="group-topic-list">{topics.map(topic=><div className="group-topic-row" key={topic.id} data-archived={topic.archived}><button onClick={()=>exit(async()=>{await onTopic(topic.id);onClose()})}><span style={{'--topic-color':GROUP_COLORS[topic.color]} as CSSProperties}>{topic.icon||'💬'}</span><strong>{topic.id==='general'&&topic.name==='General'?t('General'):topic.name}<small>{topic.archived?t('Archived'):topic.closed?t('Closed topic'):t('Open discussion')}</small></strong>{topic.pinned&&<Icon name="pinned"/>}<Icon name="chevron-right"/></button>{info?.canManage&&<button className="group-topic-settings-open" aria-label={t('Settings for topic {0}',[topic.name])} onClick={()=>setTopicSettings(topic)}><Icon name="settings-gear"/></button>}</div>)}</div>{info?.canManage&&<form className="group-topic-create" onSubmit={event=>{event.preventDefault();void createTopic()}}><input value={topicName} onChange={event=>setTopicName(event.target.value)} maxLength={80} placeholder={t('New topic name')} aria-label={t('New topic name')}/><button className="group-primary" disabled={busy||!topicName.trim()}><Icon name="add"/>{t('Create topic')}</button></form>}</>)}
   </div>
 </MessageWorkspace>
}
