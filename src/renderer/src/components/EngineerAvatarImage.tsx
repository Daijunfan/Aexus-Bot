import {useContext,useEffect,useId,useRef,useState} from 'react'
import type {EngineerAvatar} from '../../../shared/engineer-avatars'
import {useMessageMotion} from '../chat/surfaceMotion'
import {CanvasMotion} from '../office/motion'
import {watchMessageAvatar} from './avatarVisibility'

const images = import.meta.glob<string>('../assets/engineers/{portraits,motion}/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
})

export function EngineerAvatarImage({id, animated}: {id: EngineerAvatar; animated?: boolean}) {
  const label = useId(), node = useRef<HTMLImageElement>(null)
  const [visible,setVisible] = useState(false), [playing,setPlaying] = useState(false)
  const auto = animated === undefined
  const allowed = useContext(CanvasMotion)
  const motion = useMessageMotion(allowed && auto)
  useEffect(() => {
    if (!motion || !node.current) { setVisible(false); return }
    return watchMessageAvatar(node.current,setVisible)
  },[motion])
  useEffect(() => {
    setPlaying(false)
    if (!motion || !visible) return
    const seed = [...id+label].reduce((sum,char,index)=>sum+char.charCodeAt(0)*(index+1),0)
    let timer: ReturnType<typeof setTimeout>
    const play = () => {
      setPlaying(true)
      timer = setTimeout(() => {
        setPlaying(false)
        timer = setTimeout(play,9500+seed%3200)
      },3250)
    }
    timer=setTimeout(play,900+seed%3000)
    return () => clearTimeout(timer)
  },[id,label,motion,visible])
  const moving = animated ?? (motion && visible && playing)
  const path = `../assets/engineers/${moving ? 'motion' : 'portraits'}/${id}.webp`
  return <img ref={node} src={images[path]} alt="" aria-hidden="true" decoding="async" draggable={false}
    style={{width:'100%',height:'100%',objectFit:'contain',display:'block'}}/>
}
