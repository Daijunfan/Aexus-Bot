import {memo,useCallback,useMemo} from 'react'
import {messageImageIndex,messageImageIndices} from '../../../shared/message-inline-images'
import {MessageImage,MessageImages} from './MessageImage'
import {RichMessageText} from './RichMessageText'

export const MessageRichBody=memo(function MessageRichBody({text,paths=[],...source}:{text:string;paths?:string[];employee?:string;worker?:string;group?:string;channel?:string;messageId?:string}){
 const inline=useMemo(()=>messageImageIndices(text),[text])
 const loosePaths=useMemo(()=>paths.filter((_,index)=>!inline.has(index)),[paths,inline])
 const renderImage=useCallback((url:string,alt:string)=>{const index=messageImageIndex(url);if(index===undefined)return;return paths[index]?<span className="message-inline-photo" data-quote-atomic><MessageImage {...source} path={paths[index]} caption={alt||text}/></span>:<span>{alt}</span>},[text,paths,source.employee,source.worker,source.group,source.channel,source.messageId])
 return <><RichMessageText className="text" text={text} quoteText stateKey={source.messageId} renderImage={renderImage}/><MessageImages {...source} paths={loosePaths} caption={text}/></>
},(prev,next)=>prev.text===next.text&&prev.employee===next.employee&&prev.worker===next.worker&&prev.group===next.group&&prev.channel===next.channel&&prev.messageId===next.messageId&&(prev.paths?.length??0)===(next.paths?.length??0)&&(prev.paths??[]).every((p,i)=>p===next.paths?.[i]))
