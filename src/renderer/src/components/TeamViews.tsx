import {memo,useEffect,useRef,useState} from 'react'
import {translate as uiText,useI18n} from '../i18n'
import type {Store} from '../../../shared/types'
import type {ViewState} from '../../../shared/view'
import {APP_VIEWS} from '../../../shared/app-views'
import {presentationForView} from '../../../shared/preferences'
import {api} from '../api'
import {Icon} from './Icon'
import {useCatalog} from './useCatalog'
import {affectsInbox} from '../../../shared/store-changes'
import type {InboxEntry} from '../../../shared/messages'
import {useSelectionMotion} from '../chat/useSelectionMotion'
import {hasVisibleModalDialog as checkVisibleModalDialog,isSurfaceNodeActive as checkSurfaceNodeActive} from '../chat/useMessageSurfaceVisible'
import {handleTelegramRippleClick,handleTelegramRipplePointerDown} from '../chat/telegramRipple'

type Action=(cmd:string,args?:Record<string,unknown>)=>Promise<any>

export function isSurfaceNodeActive(el:Element|null|undefined):boolean{
  return checkSurfaceNodeActive(el)
}

export function hasVisibleModalDialog(exclude?:Element|null):boolean{
  return checkVisibleModalDialog(exclude)
}

export const TeamViews=memo(function TeamViews({store,view,act,groupUnread=0}:{store:Store;view:ViewState;act:Action;groupUnread?:number}){
  const {language}=useI18n()

  const committedMode=presentationForView(view)
  const [pendingMode,setPendingMode]=useState<string|null>(null)
  const pendingTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined)
  const navRef=useRef<HTMLElement>(null)
  const {value:inbox}=useCatalog<InboxEntry>('session.inbox',true,event=>event.channel==='direct:changed'||event.channel==='store:changed'&&affectsInbox(event.payload),80)
  const unread=inbox.filter(entry=>entry.unread&&store.sessions.some(card=>card.id===entry.employeeId&&!card.deleting)).length+groupUnread
  const modKey=api.platform==='macos'?'⌘':'Ctrl+'

  useEffect(()=>{
    setPendingMode(null)
    clearTimeout(pendingTimer.current)
  },[committedMode])

  useEffect(()=>()=>clearTimeout(pendingTimer.current),[])

  const triggerPending=(id:string)=>{
    setPendingMode(id)
    clearTimeout(pendingTimer.current)
    pendingTimer.current=setTimeout(()=>setPendingMode(null),450)
  }

  const viewKindRef=useRef(view.kind)
  viewKindRef.current=view.kind
  const activeMode=pendingMode??committedMode
  const select=(id:string)=>{
    if(['employee','clone','plugin'].includes(viewKindRef.current))triggerPending(id)
    void act('view.select',{id})
  }

  useSelectionMotion(navRef,'.app-view-button.active',`${activeMode}:${language}:${unread>0?String(unread).length:0}`)

  useEffect(()=>{
    const onKeyDown=(event:KeyboardEvent)=>{
      if(event.defaultPrevented||event.isComposing||event.altKey||event.shiftKey)return
      if(!(event.metaKey||event.ctrlKey))return
      const index=event.key==='1'?0:event.key==='2'?1:event.key==='3'?2:null
      if(index===null||index>=APP_VIEWS.length)return
      if(hasVisibleModalDialog())return
      const target=event.target instanceof HTMLElement?event.target:null
      if(target&&(target.tagName==='INPUT'||target.tagName==='TEXTAREA'||target.isContentEditable))return
      const mode=APP_VIEWS[index]
      if(!mode)return
      event.preventDefault()
      if(['employee','clone','plugin'].includes(viewKindRef.current))triggerPending(mode.id)
      void act('view.select',{id:mode.id})
    }
    window.addEventListener('keydown',onKeyDown)
    return()=>window.removeEventListener('keydown',onKeyDown)
  },[act])

  return <nav ref={navRef} className="company-navigation" data-active-view={activeMode} aria-label={uiText("Main views")} onPointerDownCapture={event=>handleTelegramRipplePointerDown(event,'.app-view-button')} onClickCapture={event=>handleTelegramRippleClick(event,'.app-view-button')}>
    {APP_VIEWS.map((mode,index)=>{
      const text=mode.label
      return <button key={mode.id} type="button" data-view-id={mode.id} data-mod-key={String(index+1)} className={`app-view-button ${mode.id}-view-trigger ${activeMode===mode.id?'active':''}`} aria-label={text} title={`${text} · ${modKey}${index+1}`} aria-pressed={activeMode===mode.id} onClick={()=>select(mode.id)}><Icon name={mode.icon}/><span>{text}</span>{mode.id==='messages'&&unread>0&&<b className="nav-unread" aria-label={uiText("{0} unread conversations",[unread])}>{unread}</b>}</button>
    })}
  </nav>
})
