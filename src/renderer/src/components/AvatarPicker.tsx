import {useEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {avatarDescription,displayAvatar,listAvatars,randomAvatar,type AvatarDescription} from '../../../shared/avatars'
import {currentAvatar,isAnimeAvatar,type AvatarKind} from '../../../shared/office'
import {useDialogFocus} from '../office/useDialogFocus'
import {Mascot} from '../office/Mascot'
import {AnimeCompanion,type CompanionPose} from '../office/AnimeCompanion'
import {translate as uiText,useI18n} from '../i18n'
import {useEnabledAvatars} from './AvatarCatalog'
import {EmployeePortrait} from './EmployeePortrait'
import {Icon} from './Icon'
import '../styles/characters.css'

/** A local selection until confirmed; cancelling never changes the parent form or Core. */
export function AvatarPicker({value,onApply,onClose,loading=false,loadError=''}:{value:AvatarKind;onApply:(avatar:AvatarKind)=>void|Promise<void>;onClose:()=>void;loading?:boolean;loadError?:string}){
 useI18n();useDialogFocus('.character-picker',true)
 const available=useEnabledAvatars(),[selected,setSelected]=useState(()=>displayAvatar(value,available)),[query,setQuery]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),search=useRef<HTMLInputElement>(null)
 const [family,setFamily]=useState<'all'|AvatarDescription['family']>('all'),[pose,setPose]=useState<CompanionPose>('idle')
 const choices=listAvatars({query,enabled:available}),character=avatarDescription(selected)
 const groups=[
  {family:'fate',title:'Fate · Holy Grail War'},
  {family:'titan',title:'Attack on Titan'},
  {family:'hunter',title:'Hunter × Hunter'},
  {family:'demon',title:'Demon Slayer'},
  {family:'kara',title:'The Garden of Sinners'},
  {family:'engineer',title:'Aexus Engineers'},
  {family:'research',title:'Aexus Research'},
  {family:'archive',title:'Other avatars'},
 ] as const
 const visibleGroups=groups.filter(group=>available.some(id=>avatarDescription(id).family===group.family))
 const shown=family==='all'?choices:choices.filter(item=>item.family===family)
 const subtitle=visibleGroups.find(group=>group.family===character.family)?.title
 const select=(id:AvatarKind)=>{setSelected(id);setPose('idle')}
 useEffect(()=>{if(!available.includes(currentAvatar(selected)))setSelected(displayAvatar(selected,available))},[available,selected])
 useEffect(()=>{setSelected(displayAvatar(value,available))},[value])
 useEffect(()=>{search.current?.focus()},[])
 const apply=async()=>{setBusy(true);setError('');try{await onApply(selected);onClose()}catch(cause){setError((cause as Error).message)}finally{setBusy(false)}}
 return createPortal(<div className="character-overlay" onKeyDown={event=>{if(event.key==='Escape'&&!event.nativeEvent.isComposing&&event.nativeEvent.keyCode!==229){event.preventDefault();event.stopPropagation();if(!busy)onClose()}}}>
  <div className="character-backdrop" onClick={()=>!busy&&onClose()}/><section className="character-dialog character-picker character-picker-dialog" role="dialog" aria-modal="true" aria-label={uiText('Choose character')}>
   <header><div><h2>{uiText('Choose character')}</h2><p>{uiText('Preview a character, then confirm your choice.')}</p></div><button type="button" className="character-close" aria-label={uiText('Close character picker')} disabled={busy} onClick={onClose}><Icon name="close"/></button></header>
   <div className="character-content"><aside className="character-preview"><div className={'character-stage'+(isAnimeAvatar(selected)?' is-head-preview':'')}>{isAnimeAvatar(selected)?<AnimeCompanion key={selected} id={selected} pose={pose} cropped/>:<Mascot key={selected} kind={selected}/>}</div><strong>{character.character}</strong>{subtitle&&<small>{uiText(subtitle)}{character.style!=='default'&&' · '+uiText(character.style==='anime'?'Original style':'Chibi')}</small>}
     {isAnimeAvatar(selected)&&<div className="character-motion-options" role="group" aria-label={uiText('Character animation')}>
      {([['idle','Idle'],['work','Working'],['greet','Greeting'],['sleep','Resting']] as const).map(([key,label])=><button type="button" key={key} aria-pressed={pose===key} onClick={()=>setPose(key)}>{uiText(label)}</button>)}
     </div>}
     {!isAnimeAvatar(selected)&&<div className="character-avatar-preview"><div><EmployeePortrait avatar={selected}/><span>{uiText('Avatar')}</span></div></div>}<button type="button" className="character-random" disabled={busy} onClick={()=>select(randomAvatar(available))}><Icon name="refresh"/>{uiText('Random character')}</button></aside>
    <div className="character-browser"><label className="character-search"><Icon name="search"/><input ref={search} aria-label={uiText('Search characters')} value={query} placeholder={uiText('Search name or character ID')} onChange={event=>setQuery(event.target.value)}/>{query&&<button type="button" aria-label={uiText('Clear character search')} onClick={()=>setQuery('')}><Icon name="close"/></button>}</label>
     {visibleGroups.length>1&&<div className="character-family-tabs" role="group" aria-label={uiText('Character series')}>
      <button type="button" aria-pressed={family==='all'} onClick={()=>setFamily('all')}>{uiText('All')}</button>
      {visibleGroups.map(group=><button type="button" key={group.family} aria-pressed={family===group.family} onClick={()=>setFamily(group.family)}>{uiText(group.title)}</button>)}
     </div>}
     <div className="character-groups">{visibleGroups.map(group=>{
      const members=shown.filter(item=>item.family===group.family)
      return members.length>0&&<section key={group.family} aria-label={uiText(group.title)}>
       <h3>{uiText(group.title)}</h3><div className="character-grid">{members.map(item=><button type="button" key={item.id} data-character={item.id} aria-label={item.name} aria-pressed={selected===item.id} disabled={busy} onClick={()=>select(item.id)}><EmployeePortrait avatar={item.id}/><strong>{item.character}</strong>{members.filter(other=>other.characterId===item.characterId).length>1&&<small>{uiText(item.style==='anime'?'Original style':'Chibi')}</small>}{selected===item.id&&<Icon name="check"/>}</button>)}</div>
      </section>
     })}{!shown.length&&<p className="character-empty">{uiText('No matching characters')}</p>}</div>
    </div></div>
   <footer><span role={error||loadError?'alert':undefined}>{(error||loadError)?uiText(error||loadError):(loading?uiText('Loading…'):uiText('{0} enabled characters',[available.length]))}</span><button type="button" className="character-cancel" disabled={busy} onClick={onClose}>{uiText('Cancel')}</button><button type="button" className="character-apply" disabled={busy||loading||!!loadError} onClick={()=>void apply()}>{uiText(busy?'Saving…':'Use character')}</button></footer>
  </section>
 </div>,document.body)
}
