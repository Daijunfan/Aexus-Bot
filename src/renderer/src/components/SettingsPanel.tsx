import {CharacterLibrary} from './CharacterLibrary'
import {useEnabledAvatars} from './AvatarCatalog'
import {translate as uiText,useI18n} from '../i18n'
import {WallpaperSettings} from './WallpaperSettings'
import {DEFAULT_MESSAGE_WALLPAPER} from '../../../shared/message-wallpaper'
import {AppSelect} from './AppSelect'
import {EngineSettings} from './EngineSettings'
import {Icon} from './Icon'
import {BackButton} from './BackButton'
import {LibraryAccessDialog} from './LibraryAccessDialog'
import {CloudHostModal} from '../library/CloudHostModal'
import {api} from '../api'
import type {CloudHost} from '../../../shared/remote'
import {isClientMac} from '../utils/clientPlatform'
import {lazy,Suspense,useEffect,useRef,useState,type CSSProperties} from 'react'
import type {Store} from '../../../shared/types'
import type {ViewState} from '../../../shared/view'
import {activeDialog,useDialogFocus} from '../office/useDialogFocus'
import {usePreferencesAutosave} from './usePreferencesAutosave'
import {onPluginFlush} from '../plugins'
import {useBeforeUnloadGuard} from './useBeforeUnloadGuard'
import {DEFAULT_PREFERENCES,DEFAULT_VIEW_APPEARANCE,PRESENTATION_VIEWS,COLOR_THEMES,THEMES,THEME_LABELS,mergePreferences,readableThemeAccent,type Preferences,type PreferencesPatch,type PresentationView,type ViewAppearance} from '../../../shared/preferences'
import '../styles/view-preferences.css'
import '../styles/creation-forms.css'

const LazyLibraryView=lazy(()=>import('./LibraryView').then(m=>({default:m.LibraryView})))

const viewLabels:Record<PresentationView,string>={chats:'Chats',messages:'Bots',news:'News'},viewIcons:Record<PresentationView,string>={chats:'comment-discussion',messages:'robot',news:'broadcast'}
const neutralThemes=THEMES.filter(theme=>!COLOR_THEMES.some(color=>color===theme))
type EmployeeDefaults=Pick<Preferences,'defaultPermissionMode'|'employeeWorkspacesRoot'>
const employeeDefaults:EmployeeDefaults={defaultPermissionMode:DEFAULT_PREFERENCES.defaultPermissionMode,employeeWorkspacesRoot:DEFAULT_PREFERENCES.employeeWorkspacesRoot}

export function SettingsPanel({value,onSave,onClose,initialView='messages',backLabel='Back to Bots',store,view:currentView,act}:{value:Preferences;onSave:(patch:PreferencesPatch)=>Promise<unknown>;onClose:()=>void;initialView?:PresentationView;backLabel?:string;store:Store;view:ViewState;act:(cmd:string,args?:Record<string,unknown>,propagateError?:boolean)=>Promise<any>}){
 useI18n()
 const enabledCharacters=useEnabledAvatars(),[characterLibrary,setCharacterLibrary]=useState(false),[enginesVisited,setEnginesVisited]=useState(false),[hostsVisited,setHostsVisited]=useState(false),[cloudHosts,setCloudHosts]=useState<CloudHost[]>([]),[hostsLoading,setHostsLoading]=useState(false),[hostModal,setHostModal]=useState<{open:boolean;host?:CloudHost|null}>({open:false}),[hostAccessOpen,setHostAccessOpen]=useState<{open:boolean;hostId?:string}>({open:false}),[licenseText,setLicenseText]=useState<string|null>(null)
 const [mode,setMode]=useState<'appearance'|'library'>(()=>currentView.settings==='library'?'library':'appearance')
 const [manualLibraryTab,setManualLibraryTab]=useState(false)
 const modeRef=useRef(mode);modeRef.current=mode
 useEffect(()=>{setManualLibraryTab(false);setMode(currentView.settings==='library'?'library':'appearance')},[currentView.settings,currentView.revision])
 useEffect(()=>{window.dispatchEvent(new CustomEvent('settings:mode-change',{detail:mode}))},[mode])
 const loadCloudHosts=async()=>{setHostsLoading(true);try{const list=await api.call<CloudHost[]>('host.list');setCloudHosts(Array.isArray(list)?list:[])}catch{setCloudHosts([])}finally{setHostsLoading(false)}}
 useEffect(()=>{if(hostsVisited)void loadCloudHosts()},[hostsVisited])
 const auto=usePreferencesAutosave(onSave),[view,setView]=useState<PresentationView>(initialView),[employeeDraft,setEmployeeDraft]=useState<Partial<EmployeeDefaults>>({}),[employeeSaving,setEmployeeSaving]=useState(false),[employeeError,setEmployeeError]=useState(''),[employeeSaved,setEmployeeSaved]=useState(false),tabs=useRef<HTMLDivElement>(null),body=useRef<HTMLDivElement>(null)
 const draft=mergePreferences(mergePreferences(value,auto.changes),employeeDraft),appearance=draft.viewAppearance[view]
 const employeePatch=Object.fromEntries(Object.entries(employeeDraft).filter(([key,next])=>next!==value[key as keyof EmployeeDefaults])) as Partial<EmployeeDefaults>,employeePending=Object.keys(employeePatch).length>0
 useBeforeUnloadGuard(employeePending||employeeSaving||auto.status==='saving'||auto.status==='error')
 const employeeSection=useRef<HTMLDetailsElement>(null)
 const pendingRevealEmployeeRef=useRef(false)
 const revealEmployeeError=()=>{
  const el=employeeSection.current
  if(!el)return false
  el.open=true
  el.scrollIntoView({block:'nearest'})
  el.querySelector<HTMLButtonElement>('button[type=submit]')?.focus({preventScroll:true})
  return true
 }
 useEffect(()=>{
  if(mode==='appearance'&&pendingRevealEmployeeRef.current){
   pendingRevealEmployeeRef.current=false
   if(employeeSection.current)employeeSection.current.open=true
   requestAnimationFrame(()=>{revealEmployeeError()})
  }
 },[mode])
 const employeeReady=()=>{
  if(!employeePending&&!employeeSaving)return true
  setEmployeeError(employeeSaving?'Wait for employee defaults to finish saving.':'Apply or discard employee defaults before leaving settings.')
  if(modeRef.current!=='appearance'||!employeeSection.current){
   pendingRevealEmployeeRef.current=true
   setMode('appearance')
  }else{
   revealEmployeeError()
  }
  return false
 }
 useEffect(()=>onPluginFlush(async()=>{if(!employeeReady())throw Error(employeeSaving?'Wait for employee defaults to finish saving.':'Apply or discard employee defaults before leaving settings.')}),[employeePending,employeeSaving])
 const customStyle={'--custom-theme-color':appearance.themeColor,'--custom-theme-accent':readableThemeAccent(appearance.themeColor)} as CSSProperties
 const changeAppearance=(patch:Partial<ViewAppearance>,delay=0)=>auto.update({viewAppearance:{[view]:patch},...(view==='messages'&&patch.theme&&(!draft.messageWallpaper||draft.messageWallpaper.palette==='theme')?{messageWallpaper:{palette:'theme' as const}}:{})},delay)
 const changeEmployee=(patch:Partial<EmployeeDefaults>)=>{setEmployeeDraft(previous=>({...previous,...patch}));setEmployeeSaved(false);setEmployeeError('')}
 useEffect(()=>{setEmployeeDraft(previous=>{const entries=Object.entries(previous).filter(([key,next])=>next!==value[key as keyof EmployeeDefaults]);return entries.length===Object.keys(previous).length?previous:Object.fromEntries(entries)})},[value.defaultPermissionMode,value.employeeWorkspacesRoot])
 const saveEmployee=async()=>{if(employeeSaving||!employeePending)return;setEmployeeSaving(true);setEmployeeError('');try{if(await onSave(employeePatch))setEmployeeSaved(true);else setEmployeeError('Settings could not be saved. Your changes are still here.')}catch(cause){setEmployeeError((cause as Error).message)}finally{setEmployeeSaving(false)}}
 const resetView=()=>auto.update({viewAppearance:{[view]:DEFAULT_VIEW_APPEARANCE[view]},...(view==='messages'?{messageWallpaper:{...DEFAULT_MESSAGE_WALLPAPER,palette:'theme',colors:['#bdcd8c'],rotation:0}}:{})})
 const resetShared=()=>auto.update({language:DEFAULT_PREFERENCES.language,pageZoom:DEFAULT_PREFERENCES.pageZoom,sidebarWidth:DEFAULT_PREFERENCES.sidebarWidth,explorerWidth:DEFAULT_PREFERENCES.explorerWidth,terminalHeight:DEFAULT_PREFERENCES.terminalHeight})
 const close=async()=>{if(employeeReady()&&await auto.flush())onClose()}
 const closeRef=useRef(close);closeRef.current=close
 useDialogFocus('.view-preferences-panel',true)
 const shouldYieldEscape=(event:{target:EventTarget|null})=>{
  if(characterLibrary||hostModal.open||hostAccessOpen.open||document.querySelector('.spotlight-dialog[aria-modal="true"],.shortcuts-dialog[aria-modal="true"],.app-select-menu,.character-library,.message-image-dialog,.library-modal-backdrop,.library-quicklook-backdrop'))return true
  const target=event.target as HTMLInputElement|null
  if(target?.closest?.('.library-view')&&target.tagName==='INPUT'&&Boolean(target.value))return true
  const active=activeDialog()
  return Boolean(active&&!active.classList.contains('view-preferences-panel'))
 }
 const shouldYieldEscapeRef=useRef(shouldYieldEscape);shouldYieldEscapeRef.current=shouldYieldEscape
 useEffect(()=>{
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.key!=='Escape'||event.defaultPrevented||event.isComposing||event.keyCode===229)return
   if(shouldYieldEscapeRef.current(event))return
   event.preventDefault();event.stopPropagation();void closeRef.current()
  }
  window.addEventListener('keydown',onKeyDown,true)
  return()=>window.removeEventListener('keydown',onKeyDown,true)
 },[])
 const chooseView=(next:PresentationView)=>{setManualLibraryTab(false);setMode('appearance');setView(next);body.current?.scrollTo({top:0,behavior:'instant'})}
 const openLibraryTab=()=>{setManualLibraryTab(true);setMode('library')}
 const totalTabs=PRESENTATION_VIEWS.length+1
 const moveTab=(event:React.KeyboardEvent,index:number)=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?totalTabs-1:(index+(event.key==='ArrowRight'?1:-1)+totalTabs)%totalTabs;if(next===PRESENTATION_VIEWS.length)openLibraryTab();else chooseView(PRESENTATION_VIEWS[next]);tabs.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus()}
 const themeButton=(theme:Preferences['theme'])=><button type="button" key={theme} data-theme-option={theme} aria-pressed={appearance.theme===theme} onClick={()=>changeAppearance({theme})}><span className={`settings-color-swatch theme-sample sample-${theme}`} style={theme==='custom'?customStyle:undefined} aria-hidden="true"/><span>{uiText(THEME_LABELS[theme])}</span>{appearance.theme===theme&&<Icon name="check"/>}</button>
 const loadLicense=()=>{if(licenseText!==null)return;void import('../../../../LICENSE?raw').then(mod=>setLicenseText(mod.default)).catch(()=>setLicenseText('GNU GPL v3'))}
 const zoomTitle=isClientMac()?uiText('⌘ + to zoom in, ⌘ − to zoom out, ⌘ 0 to reset. Applies to text, controls and terminals.'):uiText('Ctrl + to zoom in, Ctrl − to zoom out, Ctrl 0 to reset. Applies to text, controls and terminals.')
 const libraryViewProp=manualLibraryTab?{...currentView,settings:undefined,librarySection:undefined,libraryHostId:undefined,libraryQuery:undefined}:currentView
 return <div className="office-panel-wrap settings-panel-wrap" onKeyDown={event=>{if(event.key==='Escape'&&!event.defaultPrevented&&!event.nativeEvent.isComposing&&event.nativeEvent.keyCode!==229&&!shouldYieldEscape(event)){event.preventDefault();event.stopPropagation();void close()}}}><div className="panel-backdrop" onClick={()=>void close()}/><section className="office-panel preferences-panel view-preferences-panel" data-settings-mode={mode} role="dialog" aria-modal="true" aria-label={uiText('Application settings')}>
  <header className="panel-header settings-back-header"><BackButton label={backLabel} ariaLabel={uiText('Close settings')} disabled={employeeSaving} onClick={()=>void close()}/><h2>{uiText('Settings')}</h2><span className="settings-save-status" role="status" data-state={['saving','error'].includes(auto.status)?auto.status:employeePending?'pending':auto.status}><Icon name={auto.status==='saving'?'sync':auto.status==='error'?'warning':employeePending?'circle-filled':auto.status==='saved'?'check':'cloud-upload'}/><span>{uiText(auto.status==='saving'?'Saving…':auto.status==='error'?'Save failed':employeePending?'Employee defaults not applied':auto.status==='saved'?'Auto-saved':'Appearance and shared settings save automatically')}</span></span></header>
  <div ref={tabs} className="settings-view-tabs" role="tablist" aria-label={uiText('Settings for each view')}>{PRESENTATION_VIEWS.map((key,index)=><button key={key} id={'settings-tab-'+key} data-settings-tab={key} type="button" role="tab" aria-controls="settings-view-panel" aria-selected={mode==='appearance'&&view===key} tabIndex={mode==='appearance'&&view===key?0:-1} onClick={()=>chooseView(key)} onKeyDown={event=>moveTab(event,index)}><Icon name={viewIcons[key]}/>{viewLabels[key]}</button>)}<button id="settings-tab-library" data-settings-tab="library" type="button" role="tab" aria-controls="settings-library-panel" aria-selected={mode==='library'} tabIndex={mode==='library'?0:-1} onClick={openLibraryTab} onKeyDown={event=>moveTab(event,PRESENTATION_VIEWS.length)}><Icon name="library"/>{uiText('Library')}</button></div>
  {mode==='appearance'&&<nav className="settings-section-links" aria-label={uiText('Settings sections')}>
   <button type="button" onClick={()=>body.current?.scrollTo({top:0,behavior:'instant'})}>{uiText('Color scheme')}</button>
   {view==='messages'&&<button type="button" onClick={()=>body.current?.querySelector('#settings-wallpaper')?.scrollIntoView({block:'start'})}>{uiText('Chat wallpaper')}</button>}
   <button type="button" onClick={()=>body.current?.querySelector('#settings-shared')?.scrollIntoView({block:'start'})}>{uiText('Shared settings')}</button>
  </nav>}
  {auto.error&&<div className="settings-autosave-error" role="alert"><span>{uiText(auto.error)}</span><button type="button" onClick={auto.retry}>{uiText('Retry save')}</button></div>}
  {mode==='library'?<div id="settings-library-panel" className="settings-library-host" role="tabpanel" aria-labelledby="settings-tab-library"><Suspense fallback={null}><LazyLibraryView store={store} view={libraryViewProp} act={act} active={true}/></Suspense></div>:<div ref={body} className="settings-scroll-body">
   <section id="settings-view-panel" className="settings-view-section" role="tabpanel" aria-labelledby={'settings-tab-'+view}>
    <div className="settings-section-heading"><h3>{uiText('Color scheme')}</h3><button type="button" onClick={resetView}>{uiText('Reset {0} settings',[viewLabels[view]])}</button></div>
    <div className={`settings-appearance-preview theme-sample sample-${appearance.theme}`} data-preview-view={view} style={customStyle} role="img" aria-label={uiText('{0} appearance preview',[viewLabels[view]])}>
     <div className="settings-preview-identity"><Icon name={viewIcons[view]}/><span><small>{uiText('Live preview')}</small><strong>{uiText(THEME_LABELS[appearance.theme])}</strong></span></div>
     {view==='news'?<div className="settings-preview-article"><Icon name="broadcast"/><span><strong>{uiText('Morning briefing')}</strong><small>{uiText('Today')}</small></span></div>:
      <div className="settings-preview-messages"><span>{uiText('The draft is ready.')}</span><span>{uiText('I’ll take a look.')}</span></div>}
    </div>
    <h4 className="settings-theme-group-label">{uiText('Accent colors')}</h4>
    <div className="theme-presets" role="group" aria-label={uiText('Accent colors')}>{COLOR_THEMES.map(themeButton)}</div>
    <h4 className="settings-theme-group-label">{uiText('Neutral themes')}</h4>
    <div className="theme-presets" role="group" aria-label={uiText('Neutral themes')}>{neutralThemes.map(themeButton)}</div>
    {appearance.theme==='custom'&&<label className="custom-theme-color" htmlFor="custom-theme-color"><span>{uiText('Custom color')}</span><input id="custom-theme-color" name="themeColor" type="color" aria-label={uiText('Custom color')} value={appearance.themeColor} onChange={event=>changeAppearance({theme:'custom',themeColor:event.target.value},180)}/><output>{appearance.themeColor.toUpperCase()}</output></label>}
    <div className="settings-theme-actions">
     {view==='messages'?<button type="button" onClick={()=>auto.update({viewAppearance:Object.fromEntries(PRESENTATION_VIEWS.map(key=>[key,{...appearance}]))})}><Icon name="color-mode"/>{uiText('Use this color scheme in all views')}</button>:
      <button type="button" onClick={()=>auto.update({viewAppearance:{[view]:{...draft.viewAppearance.messages}}})}><Icon name="robot"/>{uiText('Use Bots appearance')}</button>}
    </div>
    {view==='messages'&&<WallpaperSettings value={draft.messageWallpaper} appearance={appearance} onChange={(messageWallpaper,delay)=>auto.update({messageWallpaper},delay)}/>}
   </section>
   <section id="settings-shared" className="settings-shared" aria-label={uiText('Shared settings')}><div className="settings-section-heading"><h3>{uiText('Shared settings')}</h3><button type="button" onClick={resetShared}>{uiText('Restore shared defaults')}</button></div>
    <div className="settings-language"><label htmlFor="interface-language">{uiText('Interface language')}</label><AppSelect id="interface-language" name="language" aria-label={uiText('Interface language')} value={draft.language} onChange={event=>auto.update({language:event.target.value as Preferences['language']})}><option value="en">English</option><option value="zh-CN">简体中文</option></AppSelect></div>
    <label className="settings-range"><span>{uiText('Page size')}<output>{Math.round(draft.pageZoom*100)}%</output></span><input aria-label={uiText('Page size')} title={zoomTitle} type="range" min="0.75" max="1.5" step="0.05" value={draft.pageZoom} onDoubleClick={()=>auto.update({pageZoom:1})} onChange={event=>auto.update({pageZoom:+event.target.value},180)}/></label>
   {api.mode==='desktop'&&api.platform==='macos'&&<label className="settings-background-tasks">
    <span>
     <strong>{uiText('Keep background tasks running')}</strong>
     <small id="background-tasks-help">{uiText('After ⌘Q closes the windows, scheduled and active tasks continue on this Mac.')}</small>
    </span>
    <input type="checkbox" role="switch" aria-label={uiText('Keep background tasks running')} aria-describedby="background-tasks-help"
     checked={draft.keepBackgroundTasksRunning} onChange={event=>auto.update({keepBackgroundTasksRunning:event.target.checked})}/>
   </label>}
   </section>
   <section className="settings-character-library"><div><h3>{uiText('Characters')}</h3><p>{uiText('{0} enabled characters',[enabledCharacters.length])}</p></div><button type="button" onClick={()=>setCharacterLibrary(true)}><Icon name="person"/>{uiText('Manage characters')}</button></section>
   <details ref={employeeSection} className="settings-disclosure settings-employee-defaults"><summary><span>{uiText('Employee defaults')}</span>{employeePending&&<small>{uiText('Not applied')}</small>}<Icon name="chevron-down"/></summary><form onSubmit={event=>{event.preventDefault();void saveEmployee()}}><fieldset disabled={employeeSaving}>
    <label>{uiText('Unified workspaces folder')}<input type="text" aria-label={uiText('Unified workspaces folder')} value={draft.employeeWorkspacesRoot} placeholder="~/Aexus-bot-workspaces" onChange={event=>changeEmployee({employeeWorkspacesRoot:event.target.value})}/><small>{uiText('Leave empty to store all new local employee workspaces under ~/Aexus-bot-workspaces/<employee-name>.')}</small></label>
    <label>{uiText('Default permissions')}<AppSelect aria-label={uiText('Default permissions')} value={draft.defaultPermissionMode} onChange={event=>changeEmployee({defaultPermissionMode:event.target.value as Preferences['defaultPermissionMode']})}><option value="default">{uiText('Ask · Approve when needed')}</option><option value="acceptEdits">{uiText('Workspace write · Allow workspace edits')}</option><option value="bypassPermissions">{uiText('Full access · Trust the engine’s system account')}</option></AppSelect><small>{uiText('Full access keeps all capabilities but does not provide operating-system isolation. Existing employee permissions are not raised automatically.')}</small></label>
    <p className="settings-help">{uiText('Employee defaults require Apply. They affect newly created employees.')} {uiText("Model defaults come from the native Coding Agent configuration.")}</p>
    {employeeError&&<p className="settings-employee-error" role="alert">{uiText(employeeError)}</p>}
    <div className="settings-employee-actions"><button type="button" className="settings-reset" onClick={()=>changeEmployee(employeeDefaults)}>{uiText('Restore employee defaults')}</button>{employeePending&&<button type="button" onClick={()=>{setEmployeeDraft({});setEmployeeError('');setEmployeeSaved(false)}}>{uiText('Discard changes')}</button>}<button type="submit" className="btn primary" disabled={employeeSaving||!employeePending}>{uiText(employeeSaving?'Saving…':'Apply employee defaults')}</button></div>{employeeSaved&&!employeePending&&<small className="settings-employee-saved" role="status">{uiText('Employee defaults saved')}</small>}
   </fieldset></form></details>
   <details className="settings-disclosure settings-engines" onToggle={event=>{if(event.currentTarget.open)setEnginesVisited(true)}}><summary><span>{uiText('Coding agent engines')}</span><Icon name="chevron-down"/></summary>{enginesVisited&&<EngineSettings/>}</details>
   <details className="settings-disclosure settings-cloud-hosts" data-settings-cloud-hosts="true" onToggle={event=>{if(event.currentTarget.open)setHostsVisited(true)}}><summary><span>{uiText('Compute & Cloud Hosts')}</span>{cloudHosts.length>0&&<small>{cloudHosts.length}</small>}<Icon name="chevron-down"/></summary>{hostsVisited&&<div className="settings-cloud-hosts-body"><p className="settings-help">{uiText('Manage remote SSH/SFTP compute hosts and agent permissions here. Remote bot workspace output folders remain browsable under Library → Workspaces.')}</p><div className="settings-employee-actions"><button type="button" className="btn primary" data-settings-add-host="true" onClick={()=>setHostModal({open:true,host:null})}><Icon name="add"/>{uiText('Add Cloud Host')}</button><button type="button" data-settings-host-access="true" onClick={()=>setHostAccessOpen({open:true})}><Icon name="shield"/>{uiText('Host Permissions')}</button><button type="button" disabled={hostsLoading} onClick={()=>void loadCloudHosts()}><Icon name="refresh"/>{uiText(hostsLoading?'Refreshing…':'Refresh')}</button></div>{hostsLoading&&cloudHosts.length===0?<p className="settings-help">{uiText('Loading cloud hosts…')}</p>:cloudHosts.length===0?<p className="settings-help">{uiText('No cloud hosts configured yet.')}</p>:<ul className="settings-cloud-hosts-list">{cloudHosts.map(host=><li key={host.id} className="settings-cloud-host-row" data-settings-host-id={host.id}><div><strong>{host.name}</strong><small>{host.host}{host.port&&host.port!==22?`:${host.port}`:''} · {host.os}{host.status?.connected?` · ${uiText('Connected')}`:''}</small></div><div className="settings-cloud-host-actions"><button type="button" onClick={()=>setHostAccessOpen({open:true,hostId:host.id})}>{uiText('Permissions')}</button><button type="button" onClick={()=>setHostModal({open:true,host})}>{uiText('Configure')}</button></div></li>)}</ul>}</div>}</details>
   <details className="settings-disclosure settings-license"><summary><span>{uiText('Open-source license')}</span><Icon name="chevron-down"/></summary><p>{uiText('Aexus Bot is distributed under GNU GPL v3, with modification and redistribution permitted under its terms and no warranty. Character assets and third-party components retain their own notices. Coding agent runtimes are installed separately under their own licenses.')}</p><details onToggle={event=>{if(event.currentTarget.open)loadLicense()}}><summary>{uiText('Read GNU GPL v3')}</summary><pre>{licenseText??uiText('Loading…')}</pre></details></details>
  </div>}
 </section>{characterLibrary&&<CharacterLibrary onClose={()=>setCharacterLibrary(false)}/>}<CloudHostModal open={hostModal.open} host={hostModal.host} onClose={()=>setHostModal({open:false})} onSaved={()=>{setHostModal({open:false});void loadCloudHosts()}} onRemoved={()=>{setHostModal({open:false});void loadCloudHosts()}} onOpenAccess={hostId=>{setHostModal({open:false});setHostAccessOpen({open:true,hostId})}}/>{hostAccessOpen.open&&<LibraryAccessDialog target="host" initialResourceIds={hostAccessOpen.hostId?[hostAccessOpen.hostId]:undefined} onClose={()=>setHostAccessOpen({open:false})} onSaved={()=>void loadCloudHosts()}/>}</div>
}
