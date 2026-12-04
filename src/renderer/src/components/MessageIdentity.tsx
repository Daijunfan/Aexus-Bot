import {memo,useEffect,useState,type ReactNode} from 'react'
import {isBotChannel,type ChatGroupView} from '../../../shared/chat-groups'
import type {PrincipalRef} from '../../../shared/management'
import {ANIME_AVATARS,SPRITE_COLORS,type AvatarKind} from '../../../shared/office'
import type {Item,Store,StoredSession} from '../../../shared/types'
import type {MessengerProfile,ProfileImageInput} from '../../../shared/messenger'
import {api} from '../api'
import {translate as uiText} from '../i18n'
import {EmployeePortrait} from './EmployeePortrait'
import {Icon} from './Icon'
import {useIsMessageHidden,useMessengerProfile} from './useMessenger'
import '../styles/message-identity.css'

const images=new Map<string,Promise<string>>()
function profileImage(sha256:string){
 let image=images.get(sha256)
 if(!image){image=api.call<ProfileImageInput>('messenger.profile-image',{sha256}).then(value=>`data:${value.mimeType};base64,${value.data}`);images.set(sha256,image);void image.catch(()=>images.delete(sha256))}
 return image
}
export const UserMessageAvatar=memo(function UserMessageAvatar({profile,preview}:{profile?:MessengerProfile;preview?:ProfileImageInput}){
 const key=profile?.image?.sha256,[image,setImage]=useState({key:'',src:''}),src=preview?`data:${preview.mimeType};base64,${preview.data}`:image.key===key?image.src:''
 useEffect(()=>{let active=true;if(key)void profileImage(key).then(src=>{if(active)setImage({key,src})}).catch(()=>{});return()=>{active=false}},[key])
 return <span className="message-user-avatar" data-user-avatar={src?'image':profile?.avatar??'default'}>{src?<img src={src} alt=""/>:profile?.avatar?<EmployeePortrait avatar={profile.avatar}/>:<Icon name="person"/>}</span>
})
const OperatorProfileAvatar=memo(function OperatorProfileAvatar(){
 const profile=useMessengerProfile()
 return <UserMessageAvatar profile={profile}/>
})
/** For Bot Channels, resolve an active publisher's portrait when a legacy post came from a replaced employee. */
export function resolveChannelPublisherFallback(
 group:Pick<ChatGroupView,'kind'|'bot'|'ownerId'|'members'>,
 store:Pick<Store,'sessions'>,
 authorName:string,
):StoredSession|undefined{
 if(!isBotChannel(group))return undefined
 const activeMembers=group.members
  .map(member=>store.sessions.find(card=>card.id===member.id&&!card.deleting))
  .filter((card):card is StoredSession=>Boolean(card))
 const basePrefix=authorName.split(/[·•]/)[0]?.trim()
 if(basePrefix){
  const matched=activeMembers.find(card=>card.title.split(/[·•]/)[0]?.trim()===basePrefix)
  if(matched)return matched
 }
 if(group.ownerId){
  const owner=store.sessions.find(card=>card.id===group.ownerId&&!card.deleting)
  if(owner)return owner
 }
 return activeMembers[0]
}
const FORMER_AGENT_CHIBI_PORTRAITS:ReadonlyArray<{avatar:AvatarKind;color?:string}>=ANIME_AVATARS.filter(id=>id.endsWith('-chibi')).map(avatar=>({avatar,color:SPRITE_COLORS[avatar]}))
function fnv1aHash(value:string):number{
 let hash=0x811c9dc5
 for(let index=0;index<value.length;index++){
  hash^=value.charCodeAt(index)
  hash=Math.imul(hash,0x01000193)
 }
 return hash>>>0
}
/** Deterministic anime chibi portrait for former/deleted employees, avoiding active teammates' portraits when possible. */
export function resolveFormerAgentPortrait(employeeId:string,authorName:string,sessions:StoredSession[]):{avatar:AvatarKind;color?:string}{
 const used=new Set<string>()
 for(const card of sessions){
  if(!card.deleting&&card.avatar)used.add(card.avatar)
 }
 const available=FORMER_AGENT_CHIBI_PORTRAITS.filter(entry=>!used.has(entry.avatar))
 const pool=available.length?available:FORMER_AGENT_CHIBI_PORTRAITS
 return pool[fnv1aHash(employeeId||authorName||'former-agent')%pool.length]
}
/** Author identity selects the portrait; the currently open employee never supplies it. */
export const MessageAuthorAvatar=memo(function MessageAuthorAvatar({author,authorName,authorAvatar,authorColor,fallbackEmployee,store,profile}:{author:PrincipalRef;authorName:string;authorAvatar?:AvatarKind;authorColor?:string;fallbackEmployee?:Pick<StoredSession,'id'|'avatar'|'color'|'engine'>;store:Store;profile?:MessengerProfile}){
 const employee=author.kind==='agent'?store.sessions.find(card=>author.employeeId===card.id):undefined
 const resolvedFormer=author.kind==='agent'&&!employee
  ?(authorAvatar
    ?{avatar:authorAvatar,color:authorColor}
    :fallbackEmployee
     ?{avatar:fallbackEmployee.avatar??(fallbackEmployee.engine==='codex'?'robot':'cat'),color:fallbackEmployee.color}
     :resolveFormerAgentPortrait(author.employeeId,authorName,store.sessions))
  :undefined
 const portraitNode=author.kind==='operator'
  ?(profile!==undefined?<UserMessageAvatar profile={profile}/>:<OperatorProfileAvatar/>)
  :employee
   ?<EmployeePortrait employeeId={employee.id} avatar={employee.avatar??(employee.engine==='codex'?'robot':'cat')} color={employee.color}/>
   :<span className="message-former-avatar" data-former-portrait={resolvedFormer!.avatar}><EmployeePortrait employeeId={author.employeeId} avatar={resolvedFormer!.avatar} color={resolvedFormer!.color}/></span>
 return <span className="message-author-avatar" data-author-kind={author.kind} data-author-id={author.kind==='agent'?author.employeeId:undefined} aria-label={author.kind==='operator'?uiText('You'):authorName}>{portraitNode}</span>
})
const PrivateMessageHiddenGuard=memo(function PrivateMessageHiddenGuard({employeeId,itemId,fallback,children}:{employeeId:string;itemId:string;fallback:ReactNode;children:ReactNode}){
 const hidden=useIsMessageHidden('employee:'+employeeId,itemId)
 if(hidden)return fallback
 return children
})
/** Private and group messages use the same real author portraits, outside their bubbles. */
export const PrivateMessageRow=memo(function PrivateMessageRow({item,employee,store,bubbleGroup,hidden,profile,children}:{item:Item;employee?:StoredSession;store:Store;bubbleGroup?:string;hidden?:boolean;profile?:MessengerProfile;children:ReactNode}){
 if(!employee||item.role==='notice'||hidden===true)return children
 if(item.role==='assistant'&&!item.questionId&&!item.blocks.some(block=>block.kind==='text'&&block.text.trim())&&!item.images?.length&&!item.files?.length)return children
 const author:PrincipalRef=item.role==='assistant'?{kind:'agent',employeeId:employee.id}:item.author??{kind:'operator'},outgoing=author.kind==='operator',name=outgoing?uiText('You'):author.kind==='agent'?store.sessions.find(card=>card.id===author.employeeId)?.title??uiText('Former teammate'):employee.title
 const row=<div className={'private-message-row '+(outgoing?'is-outgoing':'is-incoming')} data-bubble-group={bubbleGroup}><MessageAuthorAvatar author={author} authorName={name} store={store} profile={profile}/>{children}</div>
 if(hidden===undefined)return <PrivateMessageHiddenGuard employeeId={employee.id} itemId={item.id} fallback={children}>{row}</PrivateMessageHiddenGuard>
 return row
})
