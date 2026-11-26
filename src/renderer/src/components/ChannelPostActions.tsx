import {memo,useEffect,useRef,useState} from 'react'
import type {ChannelDownloadResult,ChannelPost,ChannelSaveResult} from '../../../shared/channels'
import type {FileLocation} from '../../../shared/transfers'
import {normalizeQuoteText,quoteText,type MessageQuote} from '../../../shared/message-quotes'
import {selectedQuote} from '../chat/quoteTextRange'
import {MESSAGE_REACTIONS,messageKey} from '../../../shared/messenger'
import {api} from '../api'
import {interfaceLanguage,translate as uiText,useI18n} from '../i18n'
import {openChannelFolderInLibrary} from '../library/openChannelInLibrary'
import {downloadBrowserFile} from '../web/files'
import {useMessageOwner} from '../chat/MessageViewport'
import {useMessageCopy} from '../chat/useMessageCopy'
import {MessageMenu,messageContextAnchor,selectedMessageText} from './MessageMenu'
import {useMessengerActions,useMessengerMeta} from './useMessenger'
import {postPhotos} from './channel-post-model'
import {formatChannelAuthor} from './ChannelAvatar'
import {Icon} from './Icon'
import {useMessageExpression,type ReactionAcknowledgement} from '../chat/messageExpressionMotion'
import {emitAmbientFeedback} from '../chat/ambientFeedback'
import {saveSnippetToStudyMindMap} from '../chat/saveToStudyMindMap'

/** Cards and full articles share the same context actions and canonical content. */
export const ChannelPostActions=memo(function ChannelPostActions({post,onChanged,onAuthor,onReply,onReveal}:{post:ChannelPost;onChanged:(post:ChannelPost|null)=>void;onAuthor:(sourceId:string)=>void;onReply?:()=>void;onReveal?:()=>void}){
 useI18n()
 const isZh=interfaceLanguage()==='zh-CN'
 const root=useRef<HTMLDivElement>(null),alive=useRef(true),actions=useMessengerActions(),meta=useMessengerMeta(),clipboard=useMessageCopy('')
 const [menu,setMenu]=useState<ReturnType<typeof messageContextAnchor>|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[selectedCopy,setSelectedCopy]=useState<string|undefined>(),[selectedQuoteSnap,setSelectedQuoteSnap]=useState<MessageQuote|null>(null),[acknowledgement,setAcknowledgement]=useState<ReactionAcknowledgement|null>(null)
 const conversation='channel:'+post.channelId,reaction=meta?.state.messages[messageKey(conversation,post.id)]?.reaction,owner=menu?root.current?.closest<HTMLElement>('article'):null
 const hasText=!!(post.title?.trim()||post.body.trim()||post.bodyTruncated),hasAttachments=!!(post.files?.length||postPhotos(post).length)
 useMessageExpression(root,reaction,acknowledgement)
 useMessageOwner(!!menu)
 useEffect(()=>{alive.current=true;const owner=root.current?.closest('article');if(!owner)return;const open=(event:MouseEvent)=>{event.preventDefault();event.stopPropagation();const copyText=selectedMessageText(owner);setSelectedCopy(copyText);const sel=getSelection();setSelectedQuoteSnap(copyText&&sel&&!sel.isCollapsed&&sel.rangeCount===1?selectedQuote(owner,post.body,sel.getRangeAt(0)):null);setError('');setMenu(messageContextAnchor(event))};owner.addEventListener('contextmenu',open);return()=>{alive.current=false;owner.removeEventListener('contextmenu',open)}},[post.body])
 const run=async(work:()=>Promise<void>)=>{if(busy)return;setBusy(true);setError('');try{await work();if(alive.current)setMenu(current=>current===menu?null:current)}catch(cause){const msg=cause instanceof Error?cause.message:String(cause);if(alive.current)setError(msg);emitAmbientFeedback({source:'error',dedupeKey:'mindmap-save-error',tone:'error',icon:'warning',label:msg})}finally{if(alive.current)setBusy(false)}}
 const complete=()=>post.bodyTruncated?api.call<ChannelPost>('channel.post',{id:post.id}):Promise.resolve(post)
 const copy=()=>run(async()=>{const value=selectedCopy===undefined?await complete():undefined,text=value?[value.title,value.body].filter(Boolean).join('\n\n'):'';const content=selectedCopy??(text.trim()?text:[...(value!.files??[]).map(file=>file.name),...postPhotos(value!).map(photo=>photo.name)].join('\n'));if(!content||!await clipboard.copy(content))throw Error('Could not copy');emitAmbientFeedback({icon:'check',tone:'success',label:uiText('Copied to clipboard')})})
 const ensureMessagesView=(channelId:string)=>{if(typeof document!=='undefined'&&document.documentElement.dataset.presentation&&document.documentElement.dataset.presentation!=='messages'){void api.call('view.open',{kind:'messages',channelId}).catch(()=>{})}}
 const forward=()=>run(async()=>{const value=await complete();actions?.setForward({messages:[{conversation:'channel:'+post.channelId,id:post.id}],text:[value.title,value.body,value.url].filter(Boolean).join('\n\n'),images:postPhotos(value).length});ensureMessagesView(post.channelId)})
 const quoteToChat=()=>run(async()=>{const value=await complete();actions?.setReplyTarget({conversation:'channel:'+post.channelId,id:post.id,text:[value.title,value.body,value.url].filter(Boolean).join('\n\n'),images:postPhotos(value).length});ensureMessagesView(post.channelId)})
 const pinToMindMap=()=>run(async()=>{const excerpt=selectedCopy?.trim();const value=await complete();const fullText=[value.title,value.body].filter(Boolean).join('\n\n').trim();const snippet=excerpt||fullText;if(!snippet)throw Error('Empty article');const normExcerpt=excerpt?normalizeQuoteText(excerpt):'';const snapOffset=excerpt&&selectedQuoteSnap&&selectedQuoteSnap.text===normExcerpt?selectedQuoteSnap.offset:-1;const foundIdx=snapOffset>=0?snapOffset:(normExcerpt?quoteText(value.body||'').indexOf(normExcerpt):-1);const author=formatChannelAuthor(value.plugin,value.authorName||value.sourceName);await saveSnippetToStudyMindMap({text:snippet,quoteOffset:foundIdx>=0?foundIdx:undefined,title:!excerpt&&value.title?.trim()?value.title.trim():undefined,sourceTitle:value.sourceName||author,authorName:author,conversation:'channel:'+value.channelId,messageId:value.id,channelId:value.channelId,channelPostId:value.id,url:value.url||undefined})})
 const save=()=>run(async()=>{const nextSaved=!post.saved,value=await api.call<ChannelSaveResult>('channel.save',{id:post.id,saved:nextSaved});onChanged('expired' in value?null:value);emitAmbientFeedback({icon:'bookmark',tone:nextSaved?'success':'info',label:uiText(nextSaved?'Saved article':'Remove from saved')})})
 const saveToChannelFolder=()=>run(async()=>{await api.call<ChannelDownloadResult>('channel.download',{id:post.id});emitAmbientFeedback({icon:'check',tone:'success',label:uiText('Saved to channel folder'),action:{label:uiText('Open in Library'),onClick:()=>void openChannelFolderInLibrary(post.channelId)}})})
 const download=()=>run(async()=>{const value=await api.call<{download:FileLocation}>('channel.export',{id:post.id});if(api.mode==='web')downloadBrowserFile(value.download);else await api.call('transfer.download-save',{from:value.download})})
 const react=(emoji:string,from?:DOMRect)=>run(async()=>{const next=reaction===emoji?'':emoji;if(!await actions?.message(conversation,post.id,{reaction:next}))throw Error('Update not confirmed. Check the current state before retrying.');if(next&&from&&alive.current)setAcknowledgement({emoji:next,from})})
 return <><div ref={root} hidden/>{reaction&&<div className="message-annotations channel-personal-reaction"><button disabled={busy} className="message-reaction" data-emoji={reaction} aria-label={uiText('Remove reaction {0}',[reaction])} title={uiText('Personal reaction in Aexus')} onClick={()=>void react(reaction)}>{reaction}<span>{uiText('Your reaction')}</span></button></div>}{error&&!menu&&<p className="channel-inline-error" role="alert">{uiText(error)}</p>}
  {menu&&<MessageMenu anchor={menu} owner={owner} busy={busy} label={uiText('Article actions')} onClose={()=>setMenu(null)}>
   {actions&&<div className="message-reaction-picker" role="group" aria-label={uiText('Your reaction')} title={uiText('Personal reaction in Aexus')}>{MESSAGE_REACTIONS.map(emoji=><button key={emoji} disabled={busy} role="menuitemradio" aria-checked={reaction===emoji} aria-label={uiText('React {0}',[emoji])} onClick={event=>void react(emoji,event.currentTarget.getBoundingClientRect())}><span aria-hidden="true">{emoji}</span></button>)}</div>}
   {error&&<p className="message-menu-error" role="alert">{uiText(error)}</p>}
   {onReply&&<button role="menuitem" disabled={busy} onClick={()=>{setMenu(null);onReply()}}><Icon name="reply"/>{uiText('Reply')}</button>}
   {(selectedCopy||hasText||hasAttachments)&&<button role="menuitem" disabled={busy} onClick={()=>void copy()}><Icon name="copy"/>{uiText(selectedCopy?'Copy selected text':hasText?'Copy text':'Copy attachment names')}</button>}
   {(selectedCopy||hasText)&&<button role="menuitem" data-channel-action="pin-to-mindmap" disabled={busy} onClick={()=>void pinToMindMap()}><Icon name="git-merge"/>{isZh?'摘录至精读脑图':'Pin to MindMap'}</button>}
   <button role="menuitem" disabled={!actions||busy} onClick={()=>void forward()}><Icon name="arrow-right"/>{uiText('Forward message')}</button>
   <button role="menuitem" disabled={!actions||busy} onClick={()=>void quoteToChat()}><Icon name="reply"/>{uiText('Quote to chat')}</button>
   <button role="menuitem" disabled={busy} onClick={()=>void save()}><Icon name="bookmark"/>{uiText(post.saved?'Remove from saved':'Save article')}</button>
   <button role="menuitem" disabled={busy} onClick={()=>void saveToChannelFolder()}><Icon name="cloud-download"/>{uiText('Save to channel folder')}</button>
   <button role="menuitem" disabled={busy} onClick={()=>{setMenu(null);void openChannelFolderInLibrary(post.channelId)}}><Icon name="folder-library"/>{uiText('Open channel folder in Library')}</button>
   <button role="menuitem" disabled={busy} onClick={()=>void download()}><Icon name="desktop-download"/>{uiText('Download article and images')}</button>
   {post.url&&<button role="menuitem" disabled={busy} onClick={()=>void run(()=>api.call('external.open',{url:post.url}))}><Icon name="link"/>{uiText('Original')}</button>}
   {onReveal&&<button role="menuitem" disabled={busy} onClick={()=>{setMenu(null);onReveal()}}><Icon name="go-to-file"/>{uiText('Go to channel')}</button>}
   <button role="menuitem" disabled={busy} onClick={()=>{setMenu(null);onAuthor(post.sourceId)}}><Icon name="person"/>{uiText('Author information')}</button>
   <hr/><button role="menuitem" disabled={busy} onClick={()=>void run(async()=>{await api.call('channel.delete',{id:post.id});onChanged(null)})}><Icon name="trash"/>{uiText('Delete article')}</button>
  </MessageMenu>}
 </>
})
