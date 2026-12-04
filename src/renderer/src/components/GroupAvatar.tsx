import type {CSSProperties} from 'react'
import {GROUP_COLORS,defaultGroupColor,groupDetails,type GroupColor} from '../../../shared/group-collaboration'
import {isBotChannel,type ChatGroupView} from '../../../shared/chat-groups'
import type {Store} from '../../../shared/types'
import '../styles/group-avatar.css'
import {EmployeePortrait} from './EmployeePortrait'
import {Icon} from './Icon'

const initialsSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

function groupInitials(name: string) {
 const words = name.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? []
 const first = words[0]?.toLocaleUpperCase() ?? name.trim()
 const second = words[1]?.toLocaleUpperCase()
 const glyphs = Array.from(initialsSegmenter.segment(first), entry => entry.segment)
 if (second && /^[\p{Script=Latin}\p{N}]+$/u.test(first) && /^[\p{Script=Latin}]/u.test(second)) {
  return [glyphs[0], initialsSegmenter.segment(second)[Symbol.iterator]().next().value?.segment ?? '']
 }
 return glyphs.slice(0, words.length ? 2 : 1)
}

export function GroupMonogram({id,name,color=defaultGroupColor(id),large=false,className=''}:{id:string;name:string;color?:GroupColor;large?:boolean;className?:string}){
 const initials=groupInitials(name)
 return <span className={`group-avatar group-monogram ${large?'large ':''}${className}`} data-group-color={color}
   data-initial-count={initials.length||1} style={{'--group-accent':GROUP_COLORS[color]} as CSSProperties} aria-hidden="true">
   <span>{initials.join('')||'·'}</span>
 </span>
}

/** Group identity uses up to four actual members; cells own their portrait sizing. */
export function GroupAvatar({group,store,large=false}:{group:ChatGroupView;store:Pick<Store,'sessions'>;large?:boolean}){
 const people=group.members.flatMap(member=>{const card=store.sessions.find(card=>card.id===member.id&&!card.deleting);return card?[card]:[]}).slice(0,4)
 const color=groupDetails(group.details,group.id).color
 const channel=isBotChannel(group)
 if(!people.length)return <GroupMonogram id={group.id} name={group.name} color={color} large={large} className={channel?'group-channel-avatar':''}/>
 return <span className={`group-avatar ${large?'large ':''}${people.length>1?'group-portrait-grid':'group-portrait-single'}${channel?' group-channel-avatar':''}`} data-member-count={people.length} data-group-color={color} data-chat-kind={channel?'channel':'group'} style={{'--group-accent':GROUP_COLORS[color]} as CSSProperties} aria-hidden="true">{people.map(card=><span className="group-avatar-cell" data-group-avatar-member={card.id} key={card.id}><EmployeePortrait employeeId={card.id} avatar={card.avatar??(card.engine==='codex'?'robot':'cat')} color={card.color}/></span>)}{channel&&<i className="group-channel-badge"><Icon name="megaphone"/></i>}</span>
}
