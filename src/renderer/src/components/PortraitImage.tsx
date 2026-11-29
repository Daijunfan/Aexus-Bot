import {Mascot} from '../office/Mascot'
import {CanvasMotion} from '../office/motion'
import {memo} from 'react'
import {useDisplayedAvatar} from './AvatarCatalog'
import {avatarTint,type AvatarKind} from '../../../shared/office'
import {GROK_BOT_AVATAR,isEngineerAvatar} from '../../../shared/engineer-avatars'
import {EngineerAvatarImage} from './EngineerAvatarImage'
import {GrokAvatar} from './GrokAvatar'
import type {GrokAvatarState} from '../assets/bots/grok-native'
const portraits=import.meta.glob<string>('../assets/pets/portraits/*.webp',{eager:true,query:'?url',import:'default'})
/** Static face/silhouette crops have their own framing, independent of canvas animation boxes. */
export const PortraitImage=memo(function PortraitImage({avatar,color,className='',animated,state='idle'}:{avatar?:AvatarKind;color?:string;className?:string;animated?:boolean;state?:GrokAvatarState}){
 const display=useDisplayedAvatar(avatar,color),id=display.avatar,url=portraits[`../assets/pets/portraits/${id}.webp`]
 if(isEngineerAvatar(id))return <span className={`message-avatar portrait-image ${className}`} data-portrait={id} style={{animation:'none'}}><EngineerAvatarImage id={id} animated={animated}/></span>
 if(id===GROK_BOT_AVATAR)return <span className={`message-avatar portrait-image ${className}`} data-portrait={id}><CanvasMotion.Provider value={animated===true}><GrokAvatar state={state}/></CanvasMotion.Provider></span>
 return <span className={`message-avatar portrait-image ${className}`} data-portrait={id}>{url?<img src={url} alt="" aria-hidden="true" loading="lazy" decoding="async" style={{filter:avatarTint(id,display.color)}}/>:<CanvasMotion.Provider value={false}><Mascot compact kind={id} color={display.color} pose="pickup"/></CanvasMotion.Provider>}</span>
})
