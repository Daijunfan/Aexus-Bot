import {Children,isValidElement,type ReactElement,type ReactNode} from 'react'
import {interfaceLanguage,translate as t,useI18n} from '../i18n'
import {MessageWorkspace} from './MessageWorkspace'
import {Icon} from './Icon'

type FieldSpec={label:string;icon:string;note?:string;noteZh?:string;order:number;wide?:boolean}

const fields:Record<string,FieldSpec>={
 model:{label:'Model',icon:'cpu',order:1},
 effort:{label:'Reasoning effort',icon:'lightbulb',order:2},
 thinking:{label:'Extended thinking',icon:'lightbulb',order:3},
 fast:{label:'Fast mode',icon:'zap',order:4},
 plan:{label:'Planning mode',icon:'checklist',order:5},
 perm:{label:'Permissions',icon:'shield',order:6},
 engine:{label:'Coding agent',icon:'robot',note:'Fixed for this employee. Clone to migrate with full memory context.',order:7,wide:true},
 workspace:{label:'Execution scope',icon:'folder',order:8},
 'remote-admin':{label:'Remote administration',icon:'remote',note:'Administration applies to the existing remote host.',order:9},
 directory:{label:'Agent workspace',icon:'folder-opened',note:'The personal workspace assigned to this employee. Migrate between Local and Cloud Hosts anytime.',order:10,wide:true},
 'private-storage':{label:'Private storage',icon:'archive',note:'Stored locally on this computer, independent of the employee’s workspace.',noteZh:'保存在本机，与员工工作区相互独立。',order:11,wide:true}
}

/** Reuse the exact native controls with a focused, zero-redundancy Bot runtime layout. */
export function MessageSessionSettings({messages,open,title,onClose,children}:{messages:boolean;open:boolean;title:string;onClose:()=>void;children:ReactElement<{children?:ReactNode}>}){
 useI18n()
 const isZh=interfaceLanguage()==='zh-CN'
 if(!messages)return children
 if(!open)return null
 const rawItems=Children.toArray(children.props.children).map((child,index)=>{
  if(!isValidElement<Record<string,any>>(child))return {index,order:100+index,node:child}
  const key=child.props.control??child.props['data-control']??(String(child.props.className??'').split(' ').includes('cwd')?'directory':undefined)
  const field=key?fields[key]:undefined
  if(!field)return {index,order:100+index,node:<div className="message-runtime-note" key={index}>{child}</div>}
  return {
   index,
   order:field.order,
   node:<section className={'message-runtime-field'+(field.wide?' is-wide':'')} key={key}>
    <h3><Icon name={field.icon}/>{t(field.label)}</h3>
    <div className="message-runtime-control">{child}</div>
    {field.note&&<p>{isZh&&field.noteZh?field.noteZh:t(field.note)}</p>}
   </section>
  }
 }).sort((a,b)=>a.order-b.order||a.index-b.index)
 return <MessageWorkspace className="message-runtime-settings" size="md" title={t('Conversation settings')} subtitle={title} icon="settings-gear" onClose={onClose} closeLabel={t('Close conversation settings')}>
  <div className="message-runtime-grid">{rawItems.map(item=>item.node)}</div>
 </MessageWorkspace>
}
