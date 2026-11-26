import {memo,useContext,useEffect,useRef,useState,type CSSProperties} from 'react'
import {DEFAULT_AVATAR,isFateAvatar,type AvatarKind} from '../../../shared/office'
import {PortraitImage} from './PortraitImage'
import {Mascot} from '../office/Mascot'
import {CanvasMotion} from '../office/motion'
import {useMessageMotion} from '../chat/surfaceMotion'
import portraits from '../assets/pets/portraits/manifest.json'
import {avatarFraming} from '../../../shared/avatar-framing'
import {useDisplayedAvatar} from './AvatarCatalog'

export type MessageAvatarState='idle'|'working'|'responding'|'attention'
const crops=new Map(portraits.map(portrait=>[portrait.id,portrait]))
const visibleAvatars=new Map<Element,(visible:boolean)=>void>()
let observer:IntersectionObserver|undefined
export function watchMessageAvatar(element:Element,update:(visible:boolean)=>void){
  observer??=new IntersectionObserver(entries=>{for(const entry of entries)visibleAvatars.get(entry.target)?.(entry.isIntersecting)})
  visibleAvatars.set(element,update);observer.observe(element)
  return()=>{observer?.unobserve(element);visibleAvatars.delete(element);if(!visibleAvatars.size){observer?.disconnect();observer=undefined}}
}

export const useMessageAvatarMotion=(active=true)=>useMessageMotion(active)

const engagedHosts=new Map<Element,Set<(engaged:boolean)=>void>>()
let delegatedBound=false
function notifyEngaged(target:EventTarget|null,related:EventTarget|null,value:boolean){
 let cur=target instanceof Element?target:null
 const rel=related instanceof Node?related:null
 while(cur){
  const callbacks=engagedHosts.get(cur)
  if(callbacks){
   if(!value&&rel&&cur.contains(rel)){cur=cur.parentElement;continue}
   const next=value||(cur.matches(':hover')||cur.matches(':focus-within'))
   for(const cb of callbacks)cb(next)
  }
  cur=cur.parentElement
 }
}
const onDocPointerOver=(e:PointerEvent)=>notifyEngaged(e.target,e.relatedTarget,true)
const onDocPointerOut=(e:PointerEvent)=>notifyEngaged(e.target,e.relatedTarget,false)
const onDocFocusIn=(e:FocusEvent)=>notifyEngaged(e.target,e.relatedTarget,true)
const onDocFocusOut=(e:FocusEvent)=>notifyEngaged(e.target,e.relatedTarget,false)

function bindDelegatedListeners(){
 if(delegatedBound)return
 delegatedBound=true
 document.addEventListener('pointerover',onDocPointerOver,{passive:true})
 document.addEventListener('pointerout',onDocPointerOut,{passive:true})
 document.addEventListener('focusin',onDocFocusIn,{passive:true})
 document.addEventListener('focusout',onDocFocusOut,{passive:true})
}
function unbindDelegatedListeners(){
 if(!delegatedBound||engagedHosts.size>0)return
 delegatedBound=false
 document.removeEventListener('pointerover',onDocPointerOver)
 document.removeEventListener('pointerout',onDocPointerOut)
 document.removeEventListener('focusin',onDocFocusIn)
 document.removeEventListener('focusout',onDocFocusOut)
}
function watchAvatarEngage(host:Element,cb:(engaged:boolean)=>void){
 let set=engagedHosts.get(host)
 if(!set){set=new Set();engagedHosts.set(host,set)}
 set.add(cb)
 bindDelegatedListeners()
 return()=>{
  const current=engagedHosts.get(host)
  if(current){
   current.delete(cb)
   if(!current.size)engagedHosts.delete(host)
  }
  unbindDelegatedListeners()
 }
}

export const MessageListAvatar=memo(function MessageListAvatar({avatar=DEFAULT_AVATAR,color,state,className=''}:{avatar?:AvatarKind;color?:string;state:MessageAvatarState;continuous?:boolean;className?:string}){
  const allowed=useContext(CanvasMotion),root=useRef<HTMLSpanElement>(null),[visible,setVisible]=useState(false),[engaged,setEngaged]=useState(false),[playing,setPlaying]=useState(false)
  const motion=useMessageAvatarMotion(allowed),display=useDisplayedAvatar(avatar,color),kind=display.avatar,active=state!=='idle',portrait=crops.get(kind)
  const frame=portrait?avatarFraming(portrait.crop,portrait.frame):undefined
  const framing=frame?{'--avatar-width':frame.width,'--avatar-height':frame.height,'--avatar-left':frame.left,'--avatar-top':frame.top} as CSSProperties:undefined
  useEffect(()=>{
   if(!allowed||!motion){setVisible(false);return}
   const element=root.current;if(!element)return;return watchMessageAvatar(element,setVisible)
  },[allowed,motion])
  useEffect(()=>{
   if(!allowed||!motion||active){setEngaged(false);return}
   const el=root.current;if(!el)return
   const host=el.closest('button,[role=button],tr,.board-roster-row,.message-list-avatar')??el
   return watchAvatarEngage(host,setEngaged)
  },[allowed,motion,active])
  useEffect(()=>{
    if(!allowed||!motion||!visible){setPlaying(false);return}
    if(active||engaged){setPlaying(true);return}
    // A quiet idle greeting; no timers or sprite players run off screen.
    setPlaying(false)
    let timer:ReturnType<typeof setTimeout>,stopped=false
    const pause=7600+Array.from(kind).reduce((sum,char)=>sum+char.charCodeAt(0),0)%2600
    const tick=()=>{if(stopped)return;setPlaying(true);timer=setTimeout(()=>{setPlaying(false);timer=setTimeout(tick,pause)},1000)}
    timer=setTimeout(tick,pause)
    return()=>{stopped=true;clearTimeout(timer)}
  },[allowed,motion,visible,state,active,engaged,kind])
  return <span ref={root} className={`message-list-avatar ${className}`} data-avatar-state={state} data-avatar-playing={playing&&allowed&&motion&&visible||undefined} aria-hidden="true"><PortraitImage avatar={kind} color={display.color}/>{playing&&allowed&&motion&&visible&&<span className="message-avatar message-avatar-live" style={framing}><Mascot kind={kind} color={display.color} working={active} pose={state==='attention'?'think':active?(state==='responding'?'wave':'type'):'pickup'} compact={!isFateAvatar(kind)}/></span>}</span>
})
