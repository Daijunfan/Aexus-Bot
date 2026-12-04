import {memo,useEffect,useRef,useState,useSyncExternalStore,type DragEvent} from 'react'
import type {PluginDescriptor} from '../../../shared/plugins'
import {translate as t,useI18n} from '../i18n'
import {api} from '../api'
import {handleTelegramRippleClick,handleTelegramRipplePointerDown} from '../chat/telegramRipple'
import {hasFileDrop,dropFiles} from '../file-transfers'
import {clientModSymbol} from '../utils/clientPlatform'
import {Icon} from './Icon'
import {PluginIcon} from './PluginIcon'
import {MessageMenu} from './MessageMenu'

type NavSnapshot={canBack:boolean;canForward:boolean;backLabel?:string;forwardLabel?:string;returnPrompt?:boolean}
const noopSubscribe=()=>()=>{}

export const HistoryNavButtons=memo(function HistoryNavButtons({
  subscribe,
  getSnapshot,
  canBack=false,
  canForward=false,
  onBack,
  onForward,
  modKey,
}:{
  subscribe?:(listener:()=>void)=>()=>void
  getSnapshot?:()=>NavSnapshot
  canBack?:boolean
  canForward?:boolean
  onBack?:()=>void
  onForward?:()=>void
  modKey:string
}){
  useI18n()
  const fallback=():NavSnapshot=>({canBack,canForward})
  const nav=useSyncExternalStore(subscribe??noopSubscribe,getSnapshot??fallback,fallback)
  if(!onBack&&!onForward)return null
  const showReturn=Boolean(nav.canBack&&nav.returnPrompt)
  const backTitle=nav.backLabel
    ? `${t('Back')} · ${nav.backLabel} · ${modKey}[`
    : `${t('Navigate back')} · ${modKey}[`
  const forwardTitle=nav.forwardLabel
    ? `${t('Navigate forward')} · ${nav.forwardLabel} · ${modKey}]`
    : `${t('Navigate forward')} · ${modKey}]`
  return <div className={`header-history-nav${showReturn?' has-return-prompt':''}`} data-return-prompt={showReturn?'true':undefined} role="group" aria-label={t('Navigation')}>
    <button
      type="button"
      className={`header-history-btn header-history-back${showReturn?' is-return-prompt':''}`}
      disabled={!nav.canBack}
      aria-label={nav.backLabel?`${t('Back')}: ${nav.backLabel}`:t('Navigate back')}
      title={backTitle}
      onClick={onBack}
    >
      <Icon name="arrow-left"/>
    </button>
    <span className="header-history-divider" aria-hidden="true"/>
    <button
      type="button"
      className="header-history-btn header-history-forward"
      disabled={!nav.canForward}
      aria-label={nav.forwardLabel?`${t('Navigate forward')}: ${nav.forwardLabel}`:t('Navigate forward')}
      title={forwardTitle}
      onClick={onForward}
    >
      <Icon name="arrow-right"/>
    </button>
  </div>
})

type Props={
  plugins:PluginDescriptor[];
  active:string|null;
  settingsOpen:boolean;
  sharedOpen?:boolean;
  checkingHosts:boolean;
  canBack?:boolean;
  canForward?:boolean;
  subscribeNavState?:(listener:()=>void)=>()=>void;
  getNavSnapshot?:()=>NavSnapshot;
  onBack?:()=>void;
  onForward?:()=>void;
  onRefreshHosts:()=>void;
  onOpen:(id:string)=>void;
  onSettings:()=>void;
  onShortcuts?:()=>void;
  act:(cmd:string,args?:Record<string,unknown>)=>Promise<any>
}
/** Global tools occupy the header; content keeps the full window width. */
export const ApplicationLauncher=memo(function ApplicationLauncher({plugins,active,settingsOpen,canBack=false,canForward=false,subscribeNavState,getNavSnapshot,onBack,onForward,onOpen,onSettings,act}:Props){
 useI18n()
 const [menu,setMenu]=useState<{kind:'plugins';x:number;y:number;trigger:HTMLButtonElement}|null>(null),[error,setError]=useState(''),gear=useRef<HTMLButtonElement>(null)
 const modKey=clientModSymbol()
 useEffect(()=>setMenu(null),[active,settingsOpen])
 useEffect(()=>{
  if(!menu)return
  const onOverlay=()=>setMenu(null)
  window.addEventListener('shell:overlay-open',onOverlay)
  return()=>window.removeEventListener('shell:overlay-open',onOverlay)
 },[menu])
 const open=(kind:'plugins',element:HTMLButtonElement)=>{const rect=element.getBoundingClientRect();setMenu({kind,x:rect.left,y:rect.bottom+7,trigger:element})}
 const toggle=(kind:'plugins',element:HTMLButtonElement)=>{setError('');if(menu?.kind===kind)setMenu(null);else open(kind,element)}
 const run=(action:()=>void)=>{const trigger=menu?.trigger;setMenu(null);trigger?.focus({preventScroll:true});action()}
 const drop=(event:DragEvent)=>{if(!hasFileDrop(event.dataTransfer))return;event.preventDefault();setError('');void dropFiles(event.dataTransfer,{shared:true,path:'.'}).then(()=>{setMenu(null);return act('view.shared',{enabled:true})}).catch(cause=>{setError(cause.message)})}
 const dragOver=(event:DragEvent)=>{if(hasFileDrop(event.dataTransfer)){event.preventDefault();event.dataTransfer.dropEffect='copy'}}
 const pluginButton=(plugin:PluginDescriptor,compact=false)=><button key={plugin.id} type="button" role={compact?undefined:'menuitem'} title={plugin.name} aria-label={t('Open {0}',[plugin.name])} data-plugin={plugin.id} aria-pressed={compact?active===plugin.id:undefined} onClick={()=>compact?onOpen(plugin.id):run(()=>onOpen(plugin.id))}><PluginIcon id={plugin.id}/>{!compact&&<><span>{plugin.name}</span><Icon className="application-menu-trailing" name="link-external"/></>}</button>
 return <div
  className="company-launcher"
  data-traffic-lights={api.mode==='desktop'&&api.platform==='macos'}
  onPointerDownCapture={e=>handleTelegramRipplePointerDown(e,'.company-launcher button:not(:disabled)')}
  onClickCapture={e=>handleTelegramRippleClick(e,'.company-launcher button:not(:disabled)')}
 >
  <button ref={gear} type="button" className="application-settings-trigger" aria-label={t('Application settings')} title={`${t('Settings')} · ${modKey},`} aria-pressed={settingsOpen} data-active={settingsOpen} onClick={()=>{setMenu(null);setError('');onSettings()}} onDragOver={dragOver} onDrop={drop}><Icon name="gear"/></button>
  <HistoryNavButtons subscribe={subscribeNavState} getSnapshot={getNavSnapshot} canBack={canBack} canForward={canForward} onBack={onBack} onForward={onForward} modKey={modKey}/>
  {plugins.length>0&&<nav className="application-plugins" aria-label={t('Applications')}>{plugins.slice(0,3).map(plugin=>pluginButton(plugin,true))}</nav>}
  {plugins.length>0&&<button type="button" className="application-plugins-trigger" data-overflow={plugins.length>3} aria-label={t('Applications')} title={t('Applications')} aria-haspopup="menu" aria-expanded={menu?.kind==='plugins'} onClick={event=>toggle('plugins',event.currentTarget)} onKeyDown={event=>{if(event.key==='ArrowDown'){event.preventDefault();open('plugins',event.currentTarget)}}}><Icon name="extensions"/></button>}
  {menu&&<MessageMenu key={menu.kind} anchor={menu} trigger={menu.trigger} onClose={()=>setMenu(null)} label={t('Applications')} className="application-menu" motion="file-menu">
   <span className="application-menu-heading">{t('Applications')}</span>
   {plugins.map(plugin=>pluginButton(plugin))}
   {error&&<p role="alert">{error}</p>}
  </MessageMenu>}
 </div>
})
