import {MotionStrip} from '../chat/MotionStrip'
import {saveChatSnippetToMission} from '../chat/saveToMission'
import {saveSnippetToStudyMindMap} from '../chat/saveToStudyMindMap'
import {emitAmbientFeedback} from '../chat/ambientFeedback'
import {translate as uiText,useI18n,interfaceLanguage} from '../i18n'
import {useEffect,useRef,useState} from 'react'
import {useMessenger} from './useMessenger'
import {hasVisibleModalDialog,isSurfaceNodeActive} from './TeamViews'
import {Icon} from './Icon'
import {isImeComposing} from '../utils/clientPlatform'

export function MessageSelectionBar({conversation,messages,sourceTitle}:{conversation:string;messages:{id:string;text:string;author?:string;images?:string[]}[];sourceTitle?:string}){
  useI18n()

 const messenger=useMessenger()!,selection=messenger.selection,[copy,setCopy]=useState(''),[busy,setBusy]=useState(false),barAnchorRef=useRef<HTMLButtonElement>(null)
 useEffect(()=>{if(!copy)return;const timer=setTimeout(()=>setCopy(''),1800);return()=>clearTimeout(timer)},[copy])
 const active=selection?.conversation===conversation
 useEffect(()=>{
  if(!active)return
  const key=(event:KeyboardEvent)=>{
   if(event.key!=='Escape'||event.defaultPrevented||isImeComposing(event))return
   if(!isSurfaceNodeActive(barAnchorRef.current))return
   if(hasVisibleModalDialog()||document.querySelector('.messenger-menu,.app-select-menu'))return
   event.preventDefault();event.stopImmediatePropagation();messenger.setSelection(null)
  }
  window.addEventListener('keydown',key,true);return()=>window.removeEventListener('keydown',key,true)
 },[active,messenger.setSelection])
 if(!active)return null
 const isZh=interfaceLanguage()==='zh-CN'
 const selected=messages.filter(message=>selection.ids.includes(message.id)),text=selected.map(message=>message.text).filter(Boolean).join('\n\n'),images=selected.reduce((total,message)=>total+(message.images?.length??0),0)
 const resolvedSource=sourceTitle?.trim()||(isZh?'对话精选摘录':'Conversation Selection')
 const resolvedAuthor=selected.length===1&&selected[0]?.author?selected[0].author:(isZh?`${selected.length} 条消息摘录`:`${selected.length} selected messages`)
 const anchorMessageId=selected[0]?.id
 const update=async(patch:{saved?:boolean;hidden?:boolean})=>{setBusy(true);if(await messenger.messages(conversation,selection.ids,patch))messenger.setSelection(null);setBusy(false)}
 const pinSelectedToMindMap=async()=>{
  if(busy||!text.trim())return
  setBusy(true)
  try{
   await saveSnippetToStudyMindMap({
    text,
    sourceTitle:resolvedSource,
    authorName:resolvedAuthor,
    conversation,
    messageId:anchorMessageId,
   })
   messenger.setSelection(null)
  }catch(cause){
   emitAmbientFeedback({source:'error',dedupeKey:'mindmap-save-error',tone:'error',icon:'warning',label:cause instanceof Error?cause.message:String(cause)})
  }finally{
   setBusy(false)
  }
 }
 const pushSelectedToMission=async()=>{
  if(busy||!text.trim())return
  setBusy(true)
  try{
   await saveChatSnippetToMission({
    sourceTitle:resolvedSource,
    authorName:resolvedAuthor,
    text,
    conversation,
    messageId:anchorMessageId,
   })
   messenger.setSelection(null)
  }catch{
   /* saveChatSnippetToMission already emits error feedback */
  }finally{
   setBusy(false)
  }
 }
 return <MotionStrip className="message-selection-bar" role="toolbar" aria-label={uiText("Selected message actions")}><button ref={barAnchorRef} aria-label={uiText("Cancel message selection")} onClick={()=>messenger.setSelection(null)}><Icon name="close"/></button><strong>{uiText('{0} selected',[selection.ids.length])}</strong><span/>
  <button disabled={busy||!text.trim()} data-selection-action="pin-to-mindmap" aria-label={isZh?'批量摘录至精读脑图':'Pin selected to MindMap'} title={isZh?'将选中消息合并摘录至 Library 精读脑图':'Pin selected messages to Library MindMap'} onClick={()=>void pinSelectedToMindMap()}><Icon name="git-merge"/>{isZh?'入精读':'To Library'}</button>
  <button disabled={busy||!text.trim()} data-selection-action="save-to-mission" aria-label={isZh?'批量推入 Mission':'Save selected to Mission'} title={uiText('Save to Mission')} onClick={()=>void pushSelectedToMission()}><Icon name="notebook"/>{isZh?'推议题':'To Mission'}</button>
  <button disabled={busy||!text} aria-label={uiText("Copy selected messages")} title={uiText("Copy selected")} onClick={async()=>{try{await navigator.clipboard.writeText(text);setCopy('Copied')}catch{setCopy('Could not copy')}}}><Icon name="copy"/>{copy?uiText(copy):uiText('Copy')}</button>
  <button disabled={busy||!selected.length} aria-label={uiText("Save selected messages")} title={uiText("Save selected")} onClick={()=>void update({saved:true})}><Icon name="bookmark"/>{uiText("Save")}</button>
  <button disabled={busy||!selected.length||selected.length>50} aria-label={uiText("Forward selected messages")} title={uiText("Forward up to 50 selected messages")} onClick={()=>messenger.setForward({messages:selected.map(message=>({conversation,id:message.id})),text,images})}><Icon name="arrow-right"/>{uiText("Forward")}</button>
  <button disabled={busy||!selected.length} aria-label={uiText("Hide selected messages")} title={uiText("Hide for me; task history stays unchanged")} onClick={()=>void update({hidden:true})}><Icon name="eye-closed"/>{uiText("Hide")}</button>
 </MotionStrip>
}
export function MessageCheckbox({conversation,id}:{conversation?:string;id:string}){
  useI18n()

 const messenger=useMessenger();if(!conversation||messenger?.selection?.conversation!==conversation)return null
 return <input className="message-select-toggle" type="checkbox" aria-label={uiText("Select this message")} checked={messenger.selection.ids.includes(id)} onChange={()=>messenger.toggleSelection(conversation,id)}/>
}
