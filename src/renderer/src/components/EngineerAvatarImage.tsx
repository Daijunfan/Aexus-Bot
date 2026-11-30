import type {EngineerAvatar} from '../../../shared/engineer-avatars'

const portraits = import.meta.glob<string>('../assets/engineers/portraits/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
})

export function EngineerAvatarImage({id}: {id: EngineerAvatar}) {
  return <img src={portraits[`../assets/engineers/portraits/${id}.webp`]} alt="" aria-hidden="true" decoding="async" draggable={false}
    style={{width:'100%',height:'100%',objectFit:'contain',display:'block'}}/>
}
