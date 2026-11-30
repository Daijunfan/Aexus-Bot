import { createHash } from 'node:crypto'
import type { BotProvider } from '../../shared/bot-workers'
import type { NativeBotAction, NativeBotProfile, NativeBotPatch } from '../../shared/bot-management'
import { botPage, browserBotDirectory, browserUnavailable, chromeConnectionIdentity, type BrowserBot } from './client'

export const nativeAccountKeyAsync=chromeConnectionIdentity

export function profileVersion(profile: Omit<NativeBotProfile,'version'>) {
 return createHash('sha256').update(JSON.stringify([profile.provider,profile.nativeId,profile.name,profile.browserUrl,profile.actions])).digest('hex')
}
function browserProfile(item: BrowserBot, provider: BotProvider, actions: NativeBotAction[]=[]):NativeBotProfile {
 const result:Omit<NativeBotProfile,'version'>={
  provider,nativeId:item.nativeId,messagingId:item.messagingId,browserUrl:item.url,name:item.name,
  description:'',kind:item.kind,members:[],canManage:actions.length>0,actions,
 }
 return {...result,version:profileVersion(result)}
}
export async function readNativeCatalog(provider:BotProvider) {
 const items=await browserBotDirectory(provider)
 // The rendered sidebar can be collapsed, filtered or lazy-loaded.
 return {items:items.map(item=>browserProfile(item,provider)),complete:false}
}
export async function readNativeProfile(provider:BotProvider,id:string) {
 const item=(await browserBotDirectory(provider)).find(item=>item.nativeId===id||item.messagingId===id)
 if(!item)throw browserUnavailable('The Bot was not found in the signed-in Chrome directory.')
 const {canStop}=await botPage<{canStop?:boolean}>(provider,item.url,'surface')
 return browserProfile(item,provider,canStop?['interrupt']:[])
}
export async function connectNativeProfile(item:NativeBotProfile) {
 if(!item.browserUrl)throw browserUnavailable('Link the exact Bot conversation in Chrome.')
 await botPage(item.provider,item.browserUrl,'surface')
 return item
}
export async function configureNative(_item:NativeBotProfile,_patch:NativeBotPatch):Promise<void>{
 throw browserUnavailable('This official Chrome page has no verified Bot settings control.')
}
export async function setNativeMembers(_item:NativeBotProfile,_members:string[]):Promise<void>{
 throw browserUnavailable('This official Chrome page has no verified member editor.')
}
export async function createNativeProfile(_provider:BotProvider,_input:{name:string;description:string;kind:'private'|'group';members:string[];requestId:string}):Promise<NativeBotProfile>{
 throw browserUnavailable('This official Chrome page has no verified Bot creation control.')
}
export async function controlNative(item:NativeBotProfile,action:NativeBotAction,_requestId:string):Promise<NativeBotProfile|undefined>{
 if(action!=='interrupt'||!item.browserUrl)throw browserUnavailable('This official Chrome page has no verified control for the requested action.')
 await botPage(item.provider,item.browserUrl,'stop')
 return undefined
}
export async function deleteNative(_item:NativeBotProfile):Promise<void>{
 throw browserUnavailable('This official Chrome page has no verified Bot deletion control.')
}
