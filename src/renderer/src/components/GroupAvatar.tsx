import {useContext,type CSSProperties} from 'react'
import {NativeBotDirectoryContext,NativeBotAvatar} from './BotDirectory'
import {GROUP_COLORS,groupDetails} from '../../../shared/group-collaboration'
import type {ChatGroupView} from '../../../shared/chat-groups'
import type {Store} from '../../../shared/types'
import {BotAvatar} from './BotAvatar'
import '../styles/group-avatar.css'
import {EmployeePortrait} from './EmployeePortrait'
import {Icon} from './Icon'

/** Group identity uses up to four actual members; cells own their portrait sizing. */
export function GroupAvatar({group,store,large=false}:{group:ChatGroupView;store:Pick<Store,'sessions'>;large?:boolean}){
 const directory=useContext(NativeBotDirectoryContext),native=group.bot?.kind==='group'?directory.find(item=>item.provider===group.bot!.provider&&(item.nativeId===group.bot!.nativeId||item.messagingId===group.bot!.remoteId)):undefined
 if(group.bot)return <span className={`group-avatar bot-group-avatar ${large?'large':''}`} aria-hidden="true">{native?<NativeBotAvatar item={native} items={directory}/>:<BotAvatar provider={group.bot.provider} bot={group.bot}/>}</span>
 const people=group.members.flatMap(member=>{const card=store.sessions.find(card=>card.id===member.id);return card?[card]:[]}).slice(0,4)
 return <span className={`group-avatar ${large?'large ':''}${people.length>1?'group-portrait-grid':people.length?'group-portrait-single':''}`} data-member-count={people.length} data-group-color={groupDetails(group.details,group.id).color} style={{'--group-accent':GROUP_COLORS[groupDetails(group.details,group.id).color]} as CSSProperties} aria-hidden="true">{people.length?people.map(card=><span className="group-avatar-cell" data-group-avatar-member={card.id} key={card.id}><EmployeePortrait employeeId={card.id} avatar={card.avatar??(card.engine==='codex'?'robot':'cat')} color={card.color}/></span>):<Icon name="organization"/>}</span>
}
