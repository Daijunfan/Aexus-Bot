import {useLayoutEffect,useRef,useSyncExternalStore,type RefObject} from 'react'
import {api} from '../api'

export type SurfaceMotion='menu'|'file-menu'|'panel'|'dialog'|'strip'|'toast'
export const messageEase='cubic-bezier(.2,.9,.24,1)'
export const springEase='cubic-bezier(.22,1,.36,1)'
export const popoverSpringEase='cubic-bezier(.22,1.08,.36,1)'
let desktopWindowHidden=typeof document!=='undefined'&&document.documentElement.dataset.windowHidden==='true'
const syncWindowHiddenAttr=()=>{if(typeof document==='undefined')return;if(desktopWindowHidden)document.documentElement.dataset.windowHidden='true';else delete document.documentElement.dataset.windowHidden}
const reducedMotionMedia=typeof window!=='undefined'&&typeof window.matchMedia==='function'?window.matchMedia('(prefers-reduced-motion: reduce)'):null
export const isOsWindowHidden=()=>desktopWindowHidden||(typeof document!=='undefined'&&(Boolean(document.hidden)||document.documentElement.dataset.windowHidden==='true'))
export const motionAllowed=()=>!isOsWindowHidden()&&!(reducedMotionMedia?.matches??false)
export function inheritSurfacePalette(element:HTMLElement,owner:HTMLElement){const style=getComputedStyle(owner);for(const name of ['--message-accent','--accent','--bg-elev','--bg-hover','--bg-alt','--fg','--fg-dim','--fg-faint','--button-ink','--border','--border-soft','--surface-glass','--surface-border-subtle','--surface-specular','--shadow-popover']){const value=style.getPropertyValue(name);if(value)element.style.setProperty(name,value)}}

/** Ultra-fast opacity-only micro-veil settle for top-level view switches (never animates view containers so fixed modals never trap below .company-header). */
export function playViewReveal(element:HTMLElement,done?:()=>void){
  if(element.dataset.viewRevealVeil!=='true'){
    done?.()
    return
  }
  return playMessageMotion(
    element,
    [
      {opacity:0.07},
      {opacity:0},
    ],
    65,
    done,
    springEase,
  )
}

const motionListeners=new Set<()=>void>();let removeMotionListeners:(()=>void)|undefined
const notifyMotion=()=>{for(const notify of motionListeners)notify()}
if(typeof window!=='undefined'){
  api.onEvent(event=>{
    if(event.channel==='desktop:visibility'&&typeof event.payload?.visible==='boolean'){
      const nextHidden=!event.payload.visible
      if(desktopWindowHidden!==nextHidden){desktopWindowHidden=nextHidden;syncWindowHiddenAttr();notifyMotion()}
    }
  })
}
const subscribeMotion=(listener:()=>void)=>{motionListeners.add(listener);if(!removeMotionListeners){const media=matchMedia('(prefers-reduced-motion: reduce)'),onVis=()=>{if(!document.hidden&&desktopWindowHidden){desktopWindowHidden=false;syncWindowHiddenAttr()}notifyMotion()};const attrObserver=typeof MutationObserver!=='undefined'?new MutationObserver(()=>notifyMotion()):null;attrObserver?.observe(document.documentElement,{attributes:true,attributeFilter:['data-window-hidden']});media.addEventListener('change',notifyMotion);document.addEventListener('visibilitychange',onVis);removeMotionListeners=()=>{attrObserver?.disconnect();media.removeEventListener('change',notifyMotion);document.removeEventListener('visibilitychange',onVis)}}return()=>{motionListeners.delete(listener);if(!motionListeners.size){removeMotionListeners?.();removeMotionListeners=undefined}}}
const noopMotionSubscribe=()=>()=>{}
const disabledMotionSnapshot=()=>false
/** One shared window preference gate; sprite players only run in visible clips. */
export function useMessageMotion(active=true){return useSyncExternalStore(active?subscribeMotion:noopMotionSubscribe,active?motionAllowed:disabledMotionSnapshot)}


/** Finite animations always release listeners and finish when motion is disabled. */
export function playMessageMotion(element:Element,frames:Keyframe[],duration:number,done?:()=>void,easing:string=messageEase){
  if(!motionAllowed()){done?.();return}
  const animation=element.animate(frames,{duration,easing})
  let cleaned=false
  const finish=()=>{if(document.hidden||(reducedMotionMedia?.matches??false))animation.finish()}
  const clean=()=>{if(cleaned)return;cleaned=true;animation.removeEventListener('finish',clean);animation.removeEventListener('cancel',clean);reducedMotionMedia?.removeEventListener('change',finish);document.removeEventListener('visibilitychange',finish);done?.()}
  animation.addEventListener('finish',clean,{once:true});animation.addEventListener('cancel',clean,{once:true})
  reducedMotionMedia?.addEventListener('change',finish);document.addEventListener('visibilitychange',finish)
  return animation
}

const EXIT_PALETTE_VARS=['--message-accent','--accent','--bg-elev','--bg-hover','--bg-alt','--fg','--fg-dim','--border','--border-soft','--bg','--sidebar','--menu','--text','--muted','--subtle','--line','--strong-line','--hover','--selected','--blue','--blue-hover','--overlay','--shadow','--shadow-dialog','--shadow-card']

/** An inert, short-lived visual snapshot lets React close immediately and restore focus. */
function exitSurface(node:HTMLElement,kind:SurfaceMotion){
  if(!node.isConnected||!motionAllowed())return
  const rect=node.getBoundingClientRect(),style=getComputedStyle(node),copy=node.cloneNode(true) as HTMLElement,scale=parseFloat(getComputedStyle(document.documentElement).zoom)||1
  if(!rect.width&&!rect.height)return
  if(kind==='strip'){
    const height=rect.height/scale+parseFloat(style.marginTop)+parseFloat(style.marginBottom),spacer=document.createElement('div');spacer.dataset.messageSpacer='strip';spacer.setAttribute('aria-hidden','true');spacer.style.cssText=`height:${height}px;flex:none;pointer-events:none;overflow:hidden`
    node.before(spacer);playMessageMotion(spacer,[{height:height+'px'},{height:'0px'}],200,()=>spacer.remove())
  }
  copy.inert=true;copy.setAttribute('aria-hidden','true');copy.dataset.messageExit=kind
  // Exit snapshots are visual only; never reopen a released media grant or blob URL.
  for(const media of copy.querySelectorAll<HTMLMediaElement>('audio,video')){media.removeAttribute('src');media.removeAttribute('autoplay');media.preload='none';for(const source of media.querySelectorAll('source'))source.removeAttribute('src')}
  for(const element of [copy,...copy.querySelectorAll<HTMLElement>('*')]){element.removeAttribute('id');element.removeAttribute('autofocus');element.removeAttribute('data-reply-id');element.removeAttribute('data-group-read');element.style.setProperty('pointer-events','none','important');element.style.setProperty('animation','none','important')}
  Object.assign(copy.style,{position:'fixed',inset:'auto',left:rect.left/scale+'px',top:rect.top/scale+'px',width:rect.width/scale+'px',height:rect.height/scale+'px',maxWidth:'none',maxHeight:'none',margin:'0',boxSizing:'border-box',pointerEvents:'none',animation:'none',transform:'none',opacity:style.opacity,zIndex:style.zIndex!=='auto'?style.zIndex:kind==='menu'||kind==='file-menu'?'10100':kind==='dialog'?'10055':kind==='toast'?'10080':kind==='panel'?'95':'3'})
  for(const name of EXIT_PALETTE_VARS){const value=style.getPropertyValue(name);if(value)copy.style.setProperty(name,value)}
  if(!copy.style.getPropertyValue('--message-accent'))copy.style.setProperty('--message-accent','#5873c7')
  const missionHost=node.closest('.mission-workspace')?(document.getElementById('aexus-mission-portal')||(node.closest('.mission-workspace') as HTMLElement)):null
  ;(missionHost||document.body).append(copy)
  const sources=[node,...node.querySelectorAll<HTMLElement>('*')],targets=[copy,...copy.querySelectorAll<HTMLElement>('*')]
  sources.forEach((source,index)=>{if(source.scrollTop||source.scrollLeft){targets[index].scrollTop=source.scrollTop;targets[index].scrollLeft=source.scrollLeft}})
  const transform=kind==='panel'?'translateX(20px)':kind==='file-menu'?'translateY(-3px) scale(.98)':kind==='menu'?'translateY(4px) scale(.97)':kind==='toast'?'translateY(8px) scale(.97)':'none'
  if(kind==='dialog'){const card=copy.querySelector('[role=dialog]');if(card)playMessageMotion(card,[{transform:'none'},{transform:'translateY(8px) scale(.975)'}],190,undefined,springEase)}
  playMessageMotion(copy,[{opacity:Number(style.opacity)||1,transform:'none'},{opacity:0,transform}],kind==='dialog'?190:kind==='menu'||kind==='file-menu'?120:kind==='toast'?150:165,()=>copy.remove())
}

/** Shared timing and interruption behavior for menus, drawers and dialogs. */
export function useSurfaceMotion<T extends HTMLElement>(kind:SurfaceMotion,externalRef?:RefObject<T|null>){
  const internalRoot=useRef<T>(null)
  const root=externalRef??internalRoot
  useLayoutEffect(()=>{
    const node=root.current;if(!node)return
    // Reopening a surface replaces its previous closing snapshot.
    document.querySelectorAll(`[data-message-exit="${kind}"],[data-message-spacer="${kind}"]`).forEach(element=>element.remove())
    node.dataset.messageSurface=kind
    const transform=kind==='file-menu'?'translateY(-4px) scale(.972)':kind==='menu'?'translateY(4px) scale(.965)':kind==='panel'?'translateX(24px)':kind==='toast'?'translateY(10px) scale(.97)':kind==='strip'?'translate3d(0,-6px,0) scaleY(.94)':'none'
    const animations:Animation[]=[]
    const frames=[{opacity:kind==='menu'?.08:0,transform,...(kind==='strip'?{transformOrigin:'top center'}:{})},{opacity:1,transform:'none',...(kind==='strip'?{transformOrigin:'top center'}:{})}]
    const enterEase=kind==='dialog'?messageEase:kind==='menu'||kind==='file-menu'?popoverSpringEase:springEase
    const enter=playMessageMotion(node,frames,kind==='file-menu'?165:kind==='menu'?175:kind==='panel'?230:kind==='toast'?200:185,undefined,enterEase)
    if(enter)animations.push(enter)
    if(kind==='dialog'){const card=node.querySelector('[role=dialog]');if(card){const animation=playMessageMotion(card,[{transform:'translateY(10px) scale(.965)'},{transform:'none'}],240,undefined,springEase);if(animation)animations.push(animation)}}
    return()=>{exitSurface(node,kind);animations.forEach(animation=>animation.cancel())}
  },[kind,root])
  return root
}
