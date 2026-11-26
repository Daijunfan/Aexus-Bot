import {useEffect,useId,useLayoutEffect,useRef,useState,type CSSProperties,type HTMLAttributes,type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {translate as t,useI18n} from '../i18n'
import {useDialogFocus} from '../office/useDialogFocus'
import {useSurfaceMotion} from '../chat/surfaceMotion'
import {isSurfaceNodeActive} from './TeamViews'
import {hasVisibleFloatingMenu} from '../chat/useMessageSurfaceVisible'
import {Icon} from './Icon'
import '../styles/message-workspace.css'

type Props=Omit<HTMLAttributes<HTMLElement>,'title'|'children'>&{title:string;label?:string;subtitle?:string;icon?:string|ReactNode;className?:string;style?:CSSProperties;closeLabel?:string;onClose:()=>void;closeDisabled?:boolean;busy?:boolean;dirty?:boolean;compact?:boolean;navigation?:ReactNode;actions?:ReactNode;footer?:ReactNode;scroll?:boolean;initialFocus?:string;children:ReactNode}

function isWorkspaceHostActive(hostParent:HTMLElement|null|undefined):boolean{
 if(typeof document==='undefined')return false
 const presentation=document.documentElement.dataset.presentation
 if(presentation&&presentation!=='messages'&&(!hostParent||hostParent.closest('.message-view')))return false
 if(hostParent&&(!hostParent.isConnected||hostParent.closest('[hidden], [inert], [data-view-frozen="true"]')))return false
 for(let cur:HTMLElement|null=hostParent??null;cur;cur=cur.parentElement){
  if(cur.style.display==='none')return false
 }
 return true
}

/** One predictable surface for Message tools. Feature state and Core policy stay with the caller. */
export function MessageWorkspace({title,label=title,subtitle,icon='comment-discussion',className='',style,closeLabel,onClose,closeDisabled=false,busy=false,dirty=false,compact=false,navigation,actions,footer,scroll=true,initialFocus,children,...attributes}:Props){
 useI18n()
 const id='message-workspace-'+useId().replace(/:/g,''),surface=useSurfaceMotion<HTMLElement>('dialog')
 const hostProbeRef=useRef<HTMLSpanElement>(null)
 const openerRef=useRef<HTMLElement|null>(typeof document!=='undefined'?document.activeElement as HTMLElement|null:null)
 const onCloseRef=useRef(onClose);onCloseRef.current=onClose
 const closedBySurfaceRef=useRef(false)
 const initialPresentationRef=useRef<string|undefined>(typeof document!=='undefined'?document.documentElement.dataset.presentation:undefined)
 const [surfaceActive,setSurfaceActive]=useState(true)
 useLayoutEffect(()=>{
  const check=()=>{
   const hostParent=hostProbeRef.current?.parentElement
   const presentation=typeof document!=='undefined'?document.documentElement.dataset.presentation:undefined
   const activeNow=isWorkspaceHostActive(hostParent)&&!(hostParent&&!hostParent.closest('.message-view')&&initialPresentationRef.current&&presentation&&presentation!==initialPresentationRef.current)
   setSurfaceActive(activeNow)
   if(!activeNow&&!closedBySurfaceRef.current){
    closedBySurfaceRef.current=true
    onCloseRef.current()
   }else if(activeNow){
    closedBySurfaceRef.current=false
   }
  }
  check()
  const observer=typeof MutationObserver!=='undefined'?new MutationObserver(check):null
  if(observer&&typeof document!=='undefined'){
   observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-presentation']})
   for(let cur:HTMLElement|null=hostProbeRef.current?.parentElement??null;cur&&cur!==document.documentElement;cur=cur.parentElement){
    observer.observe(cur,{attributes:true,attributeFilter:['hidden','inert','data-view-frozen','style']})
   }
  }
  return()=>{
   observer?.disconnect()
  }
 },[])
 useDialogFocus(
  '#'+id,
  surfaceActive,
  ()=>{
   const op=openerRef.current
   return op&&isSurfaceNodeActive(op)?op:document.createElement('span')
  },
  initialFocus,
 )
 const close=()=>{if(!busy&&!closeDisabled)onClose()}
 useEffect(()=>{
  if(!surfaceActive)return
  const key=(event:KeyboardEvent)=>{
   if(event.key!=='Escape'||event.defaultPrevented||event.isComposing||event.keyCode===229)return
   if(!isWorkspaceHostActive(hostProbeRef.current?.parentElement))return
   if(surface.current?.querySelector('.picker .ctl.open, .picker > .menu')||hasVisibleFloatingMenu())return
   if(document.querySelector('.cmdk-backdrop, .spotlight-backdrop:not([hidden]), .spotlight-dialog[aria-modal="true"], .shortcuts-dialog[aria-modal="true"]'))return
   const presentation=document.documentElement.dataset.presentation
   const top=[...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')].filter(el=>!el.closest('[hidden],[inert],[data-view-frozen="true"],[aria-hidden="true"]')&&!(presentation&&presentation!=='messages'&&el.closest('.message-view'))&&getComputedStyle(el).visibility!=='hidden'&&el.getBoundingClientRect().height>0).at(-1)
   if(top?.id!==id)return
   event.preventDefault();event.stopPropagation();if(!busy&&!closeDisabled)onClose()
  }
  window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key)
 },[surfaceActive,id,busy,closeDisabled,onClose])
 return <><span ref={hostProbeRef} hidden data-workspace-host-probe="true" aria-hidden="true"/>{surfaceActive?createPortal(<div className="message-workspace-overlay">
  <div className="message-workspace-backdrop" onClick={close}/>
  <section {...attributes} ref={surface} id={id} className={'message-workspace '+className+(compact?' is-compact':'' )} style={style} role="dialog" aria-modal="true" aria-label={label} aria-busy={busy}>
   <header className="message-workspace-header">
    <button type="button" className="message-workspace-back" disabled={busy||closeDisabled} aria-label={closeLabel??t('Back to conversation')} title={closeLabel??t('Back to conversation')} onClick={close}><Icon name="arrow-left"/></button>
    <span className={'message-workspace-mark'+(typeof icon==='string'?'':' has-avatar')}>{typeof icon==='string'?<Icon name={icon}/>:icon}</span>
    <div className="message-workspace-title"><h2>{title}</h2>{subtitle&&<p>{subtitle}</p>}</div>
    <div className="message-workspace-actions">{busy?<span className="message-workspace-progress" role="status"><span className="spinner"/>{t('Working…')}</span>:dirty?<span className="message-workspace-progress" role="status">{t('Unsaved changes')}</span>:null}{actions}</div>
   </header>
   <div className={'message-workspace-layout'+(navigation?' has-navigation':'')}>
    {navigation}
    <main className={'message-workspace-content'+(!scroll?' has-own-scroll':'')}>{children}</main>
   </div>
   {footer&&<footer className="message-workspace-footer">{footer}</footer>}
  </section>
 </div>,document.body):null}</>
}

export type MessageWorkspaceSection={id:string;label:string;icon:string|ReactNode;count?:number}
export function MessageWorkspaceNav({items,value,onChange,label,className='',disabled=false}:{items:MessageWorkspaceSection[];value:string;onChange:(id:string)=>void;label:string;className?:string;disabled?:boolean}){
 return <nav className={'message-workspace-navigation '+className} aria-label={label}>{items.map(item=><button key={item.id} type="button" aria-label={item.label} title={item.count===undefined?item.label:item.label+' · '+item.count} aria-current={value===item.id?'page':undefined} aria-pressed={value===item.id} disabled={disabled} onClick={()=>onChange(item.id)}>{typeof item.icon==='string'?<Icon name={item.icon}/>:item.icon}<span>{item.label}</span>{item.count!==undefined&&<small aria-hidden="true">{item.count}</small>}</button>)}</nav>
}
