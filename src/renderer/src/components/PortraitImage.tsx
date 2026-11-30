import {Mascot} from '../office/Mascot'
import {memo} from 'react'
import {useDisplayedAvatar} from './AvatarCatalog'
import {avatarTint,type AvatarKind} from '../../../shared/office'
import {isEngineerAvatar} from '../../../shared/engineer-avatars'
import {EngineerAvatarImage} from './EngineerAvatarImage'
const portraits=import.meta.glob<string>('../assets/pets/portraits/*.webp',{eager:true,query:'?url',import:'default'})
/** Static face/silhouette crops have their own framing, independent of canvas animation boxes. */
export const PortraitImage=memo(function PortraitImage({avatar,color,className=''}:{avatar?:AvatarKind;color?:string;className?:string}){
 const display=useDisplayedAvatar(avatar,color),id=display.avatar,url=portraits[`../assets/pets/portraits/${id}.webp`]
 if(isEngineerAvatar(id))return <span className={`message-avatar portrait-image ${className}`} data-portrait={id}><EngineerAvatarImage id={id}/></span>
 return <span className={`message-avatar portrait-image ${className}`} data-portrait={id}>{url?<img src={url} alt="" aria-hidden="true" loading="lazy" decoding="async" style={{filter:avatarTint(id,display.color)}}/>:<Mascot compact kind={id} color={display.color} pose="pickup"/>}</span>
})
