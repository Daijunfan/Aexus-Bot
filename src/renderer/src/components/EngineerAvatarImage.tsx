import type {EngineerAvatar} from '../../../shared/engineer-avatars'

const images = import.meta.glob<string>('../assets/engineers/{portraits,motion}/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
})

export function EngineerAvatarImage({id, animated = false}: {id: EngineerAvatar; animated?: boolean}) {
  const path = `../assets/engineers/${animated ? 'motion' : 'portraits'}/${id}.webp`
  return <img src={images[path]} alt="" aria-hidden="true" decoding="async" draggable={false}
    style={{width:'100%',height:'100%',objectFit:'contain',display:'block'}}/>
}
