import {useState} from 'react'
import {employeeReady,type Store,type StoredSession} from '../../../shared/types'
import type {CloudHost} from '../../../shared/remote'
import {rolePolicy} from '../../../shared/roles'
import {api} from '../api'
import {translate as uiText,useI18n} from '../i18n'
import {EmployeePortrait} from './EmployeePortrait'
import {Icon} from './Icon'
import {MessageWorkspace} from './MessageWorkspace'
import {StorageHostBadge} from './StorageHostBadge'
import {useCatalog} from './useCatalog'

function shortTailPath(raw?:string){
 if(!raw)return ''
 const parts=raw.replace(/[\\/]+$/,'').split(/[\\/]/).filter(Boolean)
 if(parts.length<=2)return raw
 return `…/${parts[parts.length-1]}`
}

export function MessageEmployeesDialog({store,onClose,onNew,onOpen,onEdit,onClone,onMigrate,onRemove}:{store:Store;onClose:()=>void;onNew:()=>void;onOpen:(card:StoredSession)=>void;onEdit:(card:StoredSession)=>void;onClone?:(card:StoredSession)=>void;onMigrate?:(card:StoredSession)=>void;onRemove:(card:StoredSession)=>void}){
 useI18n()
 const [query,setQuery]=useState('')
 const {value:hosts}=useCatalog<CloudHost>('host.list',true,event=>event.channel==='store:changed'||event.channel==='hosts:changed')
 const hostById=new Map(hosts.map(host=>[host.id,host]))
 const shown=store.sessions.filter(card=>!card.deleting&&(card.title+' '+card.cwd+' '+(card.clonedContext?.sourceTitle??'')+' '+(card.hostId?hostById.get(card.hostId)?.name??'':'')).toLocaleLowerCase().includes(query.toLocaleLowerCase()))
 return <MessageWorkspace className="message-employees-dialog" size="md" title={uiText('Manage employees')} icon="person" closeLabel={uiText('Close')} onClose={onClose} scroll={false} actions={<button className="message-workspace-primary-action" onClick={()=>{onClose();onNew()}}><Icon name="add"/>{uiText('Add Employee')}</button>}>
  <label className="group-member-search"><Icon name="search"/><input type="search" aria-label={uiText('Search employees')} placeholder={uiText('Search employees')} value={query} onChange={event=>setQuery(event.target.value)}/></label>
  <div className="message-employees-list">{shown.map(card=>{const isCloud=card.workspaceMode==='cloud'||Boolean(card.hostId)||card.kind==='cloud-native-worker',host=card.hostId?hostById.get(card.hostId):undefined;return <div className="message-employee-row" key={card.id}><button className="message-employee-open" onClick={()=>{onClose();onOpen(card)}}><EmployeePortrait employeeId={card.id} avatar={card.avatar}/><span><strong style={{display:'inline-flex',alignItems:'center',gap:6,flexWrap:'wrap'}}>{card.title}{isCloud&&<StorageHostBadge location="remote" hostId={card.hostId} hostName={host?.name??card.remote?.host} os={host?.os} compact/>}</strong><small title={card.cwd}>{uiText(rolePolicy(card.managementRole).label)} · {shortTailPath(card.cwd)}</small></span></button>{onMigrate&&<button aria-label={uiText('Migrate {0}',[card.title])} title={uiText('Migrate host / storage…')} disabled={!employeeReady(card)} onClick={()=>{onClose();onMigrate(card)}}><Icon name="arrow-swap"/></button>}<button aria-label={uiText('Clone {0}',[card.title])} title={uiText('Clone employee')} disabled={!employeeReady(card)} onClick={()=>{onClose();if(onClone)onClone(card);else void api.call('view.open',{kind:'clone',employee:card.id})}}><Icon name="git-branch"/></button><button aria-label={uiText('Edit {0}',[card.title])} title={uiText('Edit employee')} onClick={()=>{onClose();onEdit(card)}}><Icon name="edit"/></button><button className="employee-row-delete" aria-label={uiText('Delete {0}',[card.title])} title={uiText('Delete employee')} onClick={()=>onRemove(card)}><Icon name="trash"/></button></div>})}{!shown.length&&<p className="message-workspace-empty">{uiText('No employees match your search.')}</p>}</div>
 </MessageWorkspace>
}
