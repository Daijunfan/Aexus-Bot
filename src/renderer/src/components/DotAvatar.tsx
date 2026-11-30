import codey from '../assets/pets/codex.webp'
import type {MessageAvatarState} from './MessageListAvatar'

/** Display Codey's first atlas frame as the Dot portrait. */
export function DotAvatar({state='idle'}:{state?:MessageAvatarState}){
 return <span className="dot-native-avatar" data-native-character="codey" data-native-state={state} data-native-frame="0:0" aria-hidden="true">
  <span className="dot-native-cell" style={{backgroundImage:'url('+codey+')',backgroundPosition:'0 0'}}/>
 </span>
}
