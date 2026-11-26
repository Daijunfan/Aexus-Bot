import fs from 'node:fs'
import path from 'node:path'
import {randomBytes,randomUUID,createHash} from 'node:crypto'
import {APP_HOME,SOCKET_PATH} from '../shared/protocol'
import type {RequestContext} from '../shared/management'
import {atomicWrite} from './atomic-file'
import {clearCredentialCache} from './bot-bridge/credentials'
import {readStore} from './store'

const operatorFile=path.join(APP_HOME,'control.token'),directory=path.join(APP_HOME,'agent-access'),registry=path.join(directory,'tokens.json')
const hash=(token:string)=>createHash('sha256').update(token).digest('hex')
type Token={employeeId:string;hash:string}
function tokens():Token[]{return fs.existsSync(registry)?JSON.parse(fs.readFileSync(registry,'utf8')):[]}
function save(value:Token[]){atomicWrite(registry,JSON.stringify(value),{fsync:false})}
export function initializeAccessChannel(){fs.mkdirSync(APP_HOME,{recursive:true,mode:0o700});if(!fs.existsSync(operatorFile))fs.writeFileSync(operatorFile,randomBytes(32).toString('hex'),{mode:0o600,flag:'wx'})}
export function authenticate(token:unknown):RequestContext{
  if(typeof token!=='string'||!token)throw Error('Authentication required')
  const digest=hash(token)
  if(fs.existsSync(operatorFile)&&digest===hash(fs.readFileSync(operatorFile,'utf8').trim()))return {principal:{kind:'operator'},requestId:randomUUID()}
  const entry=tokens().find(value=>value.hash===digest)
  if(!entry||!readStore().sessions.some(card=>card.id===entry.employeeId&&!card.deleting))throw Error('Invalid or revoked Agent credential')
  return {principal:{kind:'agent',employeeId:entry.employeeId},requestId:randomUUID(),credentialHash:digest}
}
export function credentialActive(employeeId:string,digest:string){return tokens().some(value=>value.employeeId===employeeId&&value.hash===digest)}
export function agentCredential(employeeId:string){
  if(!readStore().sessions.some(card=>card.id===employeeId&&!card.deleting))throw Error('Unknown employee')
  const folder=path.join(directory,employeeId),file=path.join(folder,'token')
  if(fs.existsSync(file)){const token=fs.readFileSync(file,'utf8').trim();if(tokens().some(value=>value.employeeId===employeeId&&value.hash===hash(token)))return {token,file,folder}}
  const token=randomBytes(32).toString('hex');fs.mkdirSync(folder,{recursive:true,mode:0o700});fs.writeFileSync(file,token,{mode:0o600});save([...tokens().filter(value=>value.employeeId!==employeeId),{employeeId,hash:hash(token)}]);clearCredentialCache();return {token,file,folder}
}
export function revokeAgentCredential(employeeId:string){save(tokens().filter(value=>value.employeeId!==employeeId));fs.rmSync(path.join(directory,employeeId,'token'),{force:true});clearCredentialCache();return {revoked:true,employeeId}}
export function removeAgentAccessData(employeeId:string){revokeAgentCredential(employeeId);fs.rmSync(path.join(directory,employeeId),{recursive:true,force:true})}
export function agentEnvironment(employeeId:string){const credential=agentCredential(employeeId),store=readStore(),card=store.sessions.find(c=>c.id===employeeId)!,plugin=card?.pluginId,cli=path.join(APP_HOME,'cli','bin');return {...(plugin?{AEXUS_BOT_PLUGIN_RPC:path.join(credential.folder,'ipc',plugin)}:{}),PATH:[path.join(credential.folder,'bin'),cli,process.env.PATH??''].join(path.delimiter),AEXUS_BOT_CLI:path.join(cli,'agents'+(process.platform==='win32'?'.cmd':'')),AEXUS_BOT_DOCS:path.join(APP_HOME,'api-docs'), AEXUS_BOT_URL:undefined,AEXUS_BOT_ALLOW_INSECURE:undefined,AEXUS_BOT_TOKEN:undefined,AEXUS_BOT_TOKEN_FILE:credential.file,AEXUS_BOT_SOCKET:SOCKET_PATH,AEXUS_BOT_HOME:APP_HOME,AEXUS_BOT_EMPLOYEE:employeeId}}
