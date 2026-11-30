import {useEffect,useId,useRef} from 'react'
import {createGrokAvatar,grokBody,grokColor,grokViewportScale,type GrokAvatarState} from '../assets/bots/grok-native'
import '../styles/bot-workers.css'

export function GrokAvatar({shape='blob',color='black',state='idle',seed,fill=1}:{shape?:string;color?:string;state?:GrokAvatarState;seed?:string;fill?:number}){
 const id=useId().replace(/[^a-zA-Z0-9_-]/g,''),root=useRef<HTMLSpanElement>(null),canvas=useRef<HTMLSpanElement>(null)
 const extent=grokViewportScale(fill)*100+'%'
 useEffect(()=>{
  const element=root.current,viewport=canvas.current;if(!element||!viewport)return
  return createGrokAvatar({id:'grok-'+id,seed:seed??id,body:grokBody(shape),appearance:{ink:[0,0,0],spot:[0,0,0],cutout:true,inkPaint:grokColor(color)},size:'100%',fill,state:'idle',isPlaying:false,isPaused:true,isFollowingPointer:false})
   .attach({host:element,canvas:viewport})
 },[id,seed,shape,color,fill])
 return <span ref={root} className="grok-native-avatar" data-native-state={state} aria-hidden="true"><span ref={canvas} className="grok-native-canvas" style={{width:extent,height:extent}}/></span>
}
