import codey from '../assets/pets/codex.webp'
import type {MessageAvatarState} from './MessageListAvatar'

/** Display Codey's first atlas frame as the Dot portrait, with subtle breathing/pulse animation while active. */
export function DotAvatar({state='idle'}:{state?:MessageAvatarState}){
 const active=state==='working'||state==='responding'
 return <span className={`dot-native-avatar${active?' is-alive':''}`} data-native-character="codey" data-native-state={state} data-native-frame="0:0" aria-hidden="true">
  <span className="dot-native-cell" style={{backgroundImage:'url('+codey+')',backgroundPosition:'0 0'}}/>
 </span>
}
