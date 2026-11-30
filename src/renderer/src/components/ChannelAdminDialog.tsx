import {useEffect,useState,type CSSProperties} from 'react'
import type {ChannelAccess,ChannelAccessGrant,ChannelAccessLevel,ChannelSource,ChannelView} from '../../../shared/channels'
import type {Store} from '../../../shared/types'
import {api} from '../api'
import {translate as t,useI18n} from '../i18n'
import {MessageAvatar} from './MessageView'
import {ChannelAvatar} from './ChannelAvatar'
import {AppSelect} from './AppSelect'
import {Icon} from './Icon'
import {MessageWorkspace} from './MessageWorkspace'
import '../styles/channel-access.css'

type Choice=ChannelAccessLevel|'inherit'
const labels:Record<Choice,string>={none:'No access',read:'Read only',write:'Read & write',inherit:'Inherit'}
const grantKey=(employeeId:string,sourceId='')=>JSON.stringify([sourceId,employeeId])
const rules=(grants:ChannelAccessGrant[])=>new Map(grants.map(grant=>[grantKey(grant.employeeId,grant.sourceId),grant]))
const displaySource=(source:ChannelSource)=>source.name||source.locator

export function ChannelAdminDialog({channel,store,initialSource,onClose}:{channel:ChannelView;store:Store;initialSource?:string;onClose:()=>void}){
 useI18n()
 const [access,setAccess]=useState<ChannelAccess>(),[draft,setDraft]=useState(rules([])),[sources,setSources]=useState<ChannelSource[]>([])
 const [scope,setScope]=useState(initialSource??''),[query,setQuery]=useState(''),[sourceQuery,setSourceQuery]=useState('')
 const [saving,setSaving]=useState(false),[discard,setDiscard]=useState(false),[reloading,setReloading]=useState(false),[saved,setSaved]=useState(false),[error,setError]=useState('')
 const dirty=Boolean(access&&(draft.size!==access.grants.length||access.grants.some(grant=>draft.get(grantKey(grant.employeeId,grant.sourceId))?.level!==grant.level)))
 const apply=(record:ChannelAccess)=>{setAccess(record);setDraft(rules(record.grants))}
 const load=()=>Promise.all([
  api.call<ChannelAccess>('channel.access',{id:channel.id}),
  api.call<ChannelSource[]>('channel.sources',{channelId:channel.id,includeDisabled:true}),
 ])
 const applySources=(list:ChannelSource[])=>{
  setSources(list)
  setScope(current=>list.some(source=>source.id===current)?current:'')
 }
 useEffect(()=>{
  let active=true
  void load().then(([record,list])=>{if(active){apply(record);applySources(list)}}).catch(cause=>{if(active)setError(cause.message)})
  return ()=>{active=false}
 },[channel.id])
 const reload=async()=>{
  setReloading(true);setError('')
  try{const [record,list]=await load();apply(record);applySources(list)}
  catch(cause){setError((cause as Error).message)}
  finally{setReloading(false)}
 }
 const save=async()=>{
  if(!access||saving||!dirty)return
  setSaving(true);setError('')
  try{apply(await api.call<ChannelAccess>('channel.access',{id:channel.id,grants:[...draft.values()],expectedRevision:access.revision}));setSaved(true)}
  catch(cause){setError((cause as Error).message)}
  finally{setSaving(false)}
 }
 const close=()=>{if(discard)setDiscard(false);else if(dirty)setDiscard(true);else onClose()}
 const activeSource=sources.find(source=>source.id===scope)
 const cardMatches=(card:Store['sessions'][number])=>[card.title,card.group].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
 const activeCards=store.sessions.filter(card=>!card.deleting)
 const employees=activeCards.filter(card=>card.managementRole!=='secretary'),secretaries=activeCards.filter(card=>card.managementRole==='secretary')
 const shown=employees.filter(cardMatches),matchedSecretaries=secretaries.filter(cardMatches)
 const choices:Choice[]=scope?['inherit','none','read','write']:['none','read','write']
 const rootLevel=(id:string)=>draft.get(grantKey(id))?.level??'none'
 const effectiveLevel=(id:string)=>draft.get(grantKey(id,scope))?.level??rootLevel(id)
 const peopleWithAccess=employees.filter(card=>effectiveLevel(card.id)!=='none').length
 const change=(employeeId:string,choice:Choice)=>{
  setSaved(false)
  setDraft(current=>{
   const next=new Map(current),key=grantKey(employeeId,scope)
   if(choice==='inherit'||!scope&&choice==='none')next.delete(key)
   else next.set(key,{employeeId,level:choice,...(scope?{sourceId:scope}:{})})
   return next
  })
 }
 const visibleSources=sources.filter(source=>[source.name,source.locator].join(' ').toLocaleLowerCase().includes(sourceQuery.trim().toLocaleLowerCase()))
 const selectScope=(id:string)=>{setScope(id);setSaved(false)}
 const disabled=saving||reloading||discard
 const navigation=access&&sources.length>0?<nav className="channel-access-rail" aria-label={t('Permission scope')} inert={discard}>
  <button className="channel-access-scope" type="button" aria-current={!scope?'page':undefined} disabled={disabled} onClick={()=>selectScope('')}><ChannelAvatar kind={channel.kind} avatar={channel.avatar} name={channel.name}/><span>{t('Platform defaults')}</span></button>
  <div className="channel-access-source-tools"><strong>{t('Subscribed channels')}</strong>{sources.length>5&&<label className="channel-access-search is-compact"><Icon name="search"/><input aria-label={t('Find a channel')} placeholder={t('Find a channel')} value={sourceQuery} onChange={event=>setSourceQuery(event.target.value)}/></label>}</div>
  <div className="channel-access-source-list">{visibleSources.map(source=><button key={source.id} type="button" className="channel-access-scope" aria-current={scope===source.id?'page':undefined} disabled={disabled} onClick={()=>selectScope(source.id)} title={displaySource(source)}><ChannelAvatar kind={source.plugin} avatar={source.sourceAvatar} name={source.name} social/><span>{displaySource(source)}</span>{!source.enabled&&<span className="channel-access-paused" title={t('Paused')}><Icon name="circle-slash"/></span>}</button>)}
  {!visibleSources.length&&<p>{t('No matching channels')}</p>}</div>
 </nav>:undefined
 return <MessageWorkspace className="channel-access-dialog" size="md" navLayout="tabs" style={{'--access-rows':Math.min(7,Math.max(2,employees.length+Number(secretaries.length>0)))} as CSSProperties} title={t('Channel access')} subtitle={channel.name} icon={<ChannelAvatar kind={channel.kind} avatar={channel.avatar} name={channel.name}/>} closeLabel={t('Close')} onClose={close} busy={saving||reloading} dirty={dirty} navigation={navigation} scroll={false} footer={<>
  <span className="channel-access-feedback" role="status">{saved&&<><Icon name="check"/>{t('Access saved')}</>}</span>
  <button disabled={saving||reloading} onClick={close}>{t(dirty?'Cancel':'Done')}</button>
  <button className="primary" disabled={disabled||!dirty} onClick={()=>void save()}>{t(saving?'Saving…':'Save access')}</button>
 </>}>
  {discard&&<div className="message-workspace-discard" role="alert"><p>{t('Discard unsaved access changes?')}</p><button onClick={()=>setDiscard(false)}>{t('Keep editing')}</button><button onClick={onClose}>{t('Discard changes')}</button></div>}
  {error&&<div className="channel-access-error" role="alert"><Icon name="warning"/><span>{t(error)}</span><button type="button" disabled={disabled} onClick={()=>void reload()}>{t('Load latest')}</button></div>}
  {!access&&!error&&<p role="status">{t('Loading access…')}</p>}
  {access&&<>
   {sources.length>0&&<div className="channel-access-mobile-scope" inert={discard}><AppSelect aria-label={t('Permission scope')} value={scope} disabled={disabled} onChange={event=>selectScope(event.target.value)}><option value="">{t('Platform defaults')}</option>{sources.map(source=><option key={source.id} value={source.id}>{displaySource(source)}</option>)}</AppSelect></div>}
   <div className="channel-access-heading"><h3>{activeSource?displaySource(activeSource):t(sources.length?'Platform defaults':'Employee permissions')}</h3><p>{t(activeSource?'Override this channel’s defaults for individual employees.':sources.length?'Applies to subscribed channels unless you set a channel override.':'Grant employees access to this channel.')}</p></div>
   <div className="channel-access-directory" inert={discard}>
    <label className="channel-access-search"><Icon name="search"/><input aria-label={t('Search employees or teams')} placeholder={t('Search employees or teams')} value={query} onChange={event=>setQuery(event.target.value)}/>{query&&<button className="channel-access-clear" type="button" onClick={()=>setQuery('')} aria-label={t('Clear search')}><Icon name="close"/></button>}</label>
    <span>{t('{0} with access',[peopleWithAccess])}</span>
   </div>
   <div className="channel-access-people" inert={discard}>
    {shown.map(card=>{
     const chosen=draft.get(grantKey(card.id,scope))?.level??(scope?'inherit':'none')
     const inherited=chosen==='inherit',available=effectiveLevel(card.id)
     return <div className="channel-access-person" key={card.id}>
      <MessageAvatar employee={card}/>
      <div className="channel-access-person-name"><strong title={card.title}>{card.title}</strong>{(inherited||card.group)&&<small>{inherited?t('Inherited access · {0}',[t(labels[available])]):card.group}</small>}</div>
      <div className="channel-access-choices" role="group" aria-label={card.title}>
       {choices.map(choice=><button type="button" key={choice} disabled={disabled} aria-pressed={chosen===choice} onClick={()=>change(card.id,choice)}>{t(labels[choice])}</button>)}
      </div>
     </div>
    })}
    {matchedSecretaries.length>0&&<details className="channel-access-secretaries" open={query.trim()?true:undefined}><summary><Icon name="lock"/><span>{t('Secretary access')}</span><small>{t('{0} by role',[matchedSecretaries.length])}</small><Icon name="chevron-down"/></summary><ul>{matchedSecretaries.map(card=><li key={card.id}><MessageAvatar employee={card}/><span>{card.title}</span><small>{t('Read & write')}</small></li>)}</ul></details>}
    {!shown.length&&!matchedSecretaries.length&&<p className="channel-access-empty">{t(query?'No employees match your search.':'No employees yet.')}</p>}
   </div>
   <p className="channel-access-help"><Icon name="info"/>{t('Read allows finding posts and images. Write also allows publishing inside Aexus.')}</p>
  </>}
 </MessageWorkspace>
}
