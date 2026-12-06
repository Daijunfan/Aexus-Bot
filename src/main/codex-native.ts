import {closeWorkerProcesses} from './worker-processes'
import {nativeWorkerEnv} from './native-worker-env'
import {protocolLines,protocolJson} from './protocol-lines'
import type {ChildProcess} from 'node:child_process'
import {DOCUMENTATION_TOOL} from './documentation-tool'
import {API_TOOL} from './api-tool'
import {DISCUSSION_TOOL} from './discussion-tool'
import {acquireCodexStartup} from './engines/startup'
import {engineExecutable} from './engines/executable'
import {engineEnvironment} from './engines/configuration'
import {employeeInstructions} from './plugins/documents'
import {readStore} from './store'
import {remoteAgentBin} from './remote-agent-access'
import {spawnEmployeeProcess} from './agent-process-isolation'
import spawn from 'cross-spawn'
import {once} from 'node:events'
import {APP_HOME,SOCKET_PATH} from '../shared/protocol'
import {childEnv} from './exec'
import {workCodexConfig} from './scope'
import {openCodexExecutor,codexControlCwd} from './codex-executor'
import {spawnRemoteAgent} from './remote-agent-process'
import type {RemoteTarget} from '../shared/remote'
import type {ImageInput} from '../shared/types'
import type {CodexEvent,SandboxMode} from './codex'

export const nativeExecutionConfig=()=>['-c','mcp_servers={}','-c','skills.include_instructions=false','-c','skills.bundled.enabled=false',
  '-c','include_apps_instructions=false','-c','memories.use_memories=false','-c','memories.generate_memories=false','--disable','memories','--disable','apps','--disable','hooks','--disable','plugins','--disable','chronicle','--disable','multi_agent']
type Args={nativeWorker?:boolean;onProcess?:(child:ChildProcess)=>void;employeeId?:string;connectionId?:string;prompt:string;images?:ImageInput[];cwd:string;workRoot?:string;permissionRoot?:string;remote?:RemoteTarget|null;nativeRemote?:RemoteTarget;remoteAdmin?:boolean;model?:string;effort?:string;serviceTier?:string;planMode?:boolean;resumeId?:string;sandbox:SandboxMode;signal:AbortSignal;onEvent:(event:CodexEvent)=>void;onRequest?:(method:string,params:any,signal:AbortSignal)=>Promise<unknown>;approvalPolicy?:string;acknowledging?:boolean;initializing?:boolean;discussionUrl?:string}
class RemoteStartupError extends Error {}
const sessions=new Map<string,NativeConnection>()
const startingTurns=new Map<string,{promise:Promise<void>;ready:()=>void}>()
type NativeConnection=Awaited<ReturnType<typeof connect>>
export const hasNativeCodexSession=(id:string)=>sessions.get(id)?.alive()??false
export const nativeCodexBusy=(id:string)=>sessions.get(id)?.busy()??false
export async function closeNativeCodexSession(id:string){const session=sessions.get(id);sessions.delete(id);startingTurns.get(id)?.ready();startingTurns.delete(id);await session?.close()}
export async function nativeCodexRequest(id:string,method:string,params:Record<string,unknown>={}){
  if(method==='turn/steer'){
    const gate=startingTurns.get(id)
    if(gate){
      let timer:NodeJS.Timeout|undefined
      try{
        await Promise.race([
          gate.promise,
          new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('等待 Codex 回合启动超时')),15000);timer.unref?.()})
        ])
      }finally{if(timer)clearTimeout(timer)}
    }
  }
  const session=sessions.get(id);if(!session?.alive())throw new Error('当前没有已连接的 Codex 会话')
  if(method==='turn/steer'&&(!session.busy()||!session.turnId()))throw new Error('当前没有运行中的 Codex 回合')
  if(method.startsWith('thread/')||method.startsWith('turn/'))params={...params,threadId:session.threadId(),...(method==='turn/steer'?{expectedTurnId:session.turnId()}:method==='turn/interrupt'?{turnId:session.turnId()}:{})}
  return session.call(method,params)
}

/** Keep fork naming on the new thread; ordinary scoped requests always target the active thread. */
export async function forkNativeCodexWorker(id:string,title:string,cwd:string){
 const session=sessions.get(id);if(!session?.alive()||!session.threadId())throw Error('Send a task before forking the native context')
 const result=await session.call('thread/fork',{threadId:session.threadId(),cwd,deferGoalContinuation:true,historyMode:'legacy'})
 const child=result.thread?.id;if(!child)throw Error('Native fork returned no identity')
 try{await session.call('thread/name/set',{threadId:child,name:title})}catch(error){await session.call('thread/delete',{threadId:child});throw error}
 return {nativeSessionId:child}
}

/** One native connection per employee keeps tools and background terminals alive between turns. */
export async function runNativeCodexTurn(binary:string,args:Args){
  if(args.employeeId&&readStore().sessions.find(card=>card.id===args.employeeId)?.accessMode==='isolated')args={...args,workRoot:undefined,sandbox:'danger-full-access'}
  let readyTurn:(()=>void)|undefined
  let gateEntry:{promise:Promise<void>;ready:()=>void}|undefined
  if(args.connectionId&&!args.acknowledging&&!args.initializing){
    let resolveReady!:()=>void
    const promise=new Promise<void>(resolve=>{resolveReady=resolve})
    const connectionId=args.connectionId
    gateEntry={promise,ready:()=>{resolveReady();if(startingTurns.get(connectionId)===gateEntry)startingTurns.delete(connectionId)}}
    readyTurn=gateEntry.ready
    startingTurns.set(connectionId,gateEntry)
  }
  let session=args.connectionId?sessions.get(args.connectionId):undefined
  try{
    if(session&&!session.alive()){await session.close();session=undefined}
    if(!session){session=await connect(binary,args);if(args.connectionId)sessions.set(args.connectionId,session)}
    try{await session.run(args,readyTurn)}catch(error){
      if(!(error instanceof RemoteStartupError)||args.signal.aborted)throw error
      // The remote executable may start after Codex's fixed 10-second handshake
      // limit. No turn has begun, so rebuilding the transport cannot repeat work.
      if(args.connectionId)sessions.delete(args.connectionId)
      await session.close();session=await connect(binary,args)
      if(args.connectionId)sessions.set(args.connectionId,session)
      await session.run(args,readyTurn)
    }
  }catch(error){if(!args.signal.aborted)args.onEvent({kind:'notice',level:'error',text:error instanceof Error?error.message:String(error)})}
  finally{readyTurn?.();if(args.connectionId&&startingTurns.get(args.connectionId)===gateEntry)startingTurns.delete(args.connectionId);if(session&&(!args.connectionId||!session.alive())){if(args.connectionId)sessions.delete(args.connectionId);await session.close()}}
}
/** Start the native structured protocol without dispatching a model turn. */
export async function startNativeCodexSession(binary:string,args:Args){
 if(!args.connectionId)throw Error('A native connection identity is required')
 if(!sessions.get(args.connectionId)?.alive())sessions.set(args.connectionId,await connect(binary,args))
}
async function connect(binary:string,initial:Args){
  const profile=initial.employeeId?readStore().sessions.find(card=>card.id===initial.employeeId)?.nativeConfigRoot:undefined
  const releaseStartup=await acquireCodexStartup(initial.nativeRemote,profile,initial.signal)
  try{
  let args=initial,threadId=initial.resumeId??'',turnId='',loaded=false,working=false,sequence=0,stderr='',dead=false,compact=false
  let loadedInstructions='',loadedPolicy='',loadedPhase='work',configuredModel=initial.nativeWorker?undefined:initial.model
  let restoreEnvironments:Array<{environmentId:string;cwd:string;runtimeWorkspaceRoots:string[]}>|undefined
  let waiting:{turnId?:string;acceptedTurnId?:string;processing:Set<string>;delivered?:boolean;read?:boolean;onTurnReady?:()=>void;resolve:()=>void;reject:(error:Error)=>void}|undefined,closing:Promise<void>|undefined
  const receipt=()=>{
    if(!waiting?.acceptedTurnId)return
    const turnId=waiting.acceptedTurnId
    if(!waiting.delivered){waiting.delivered=true;args.onEvent({kind:'input-receipt',stage:'delivered',turnId})}
    if(!waiting.read&&waiting.processing.has(turnId)){waiting.read=true;args.onEvent({kind:'input-receipt',stage:'read',turnId})}
  }
  const executor=args.remote&&!args.nativeRemote?await openCodexExecutor({...args.remote,cliBin:remoteAgentBin(args.employeeId)}):undefined
  // Permit only the authenticated application socket while retaining read-only files.
  const localControl=!!args.employeeId&&!args.remote
  const controlFlags=localControl&&args.sandbox!=='danger-full-access'?[...(!args.workRoot?['-c','default_permissions="aexus-bot-readonly"']:[]),'-c','permissions.aexus-bot-readonly.extends=":read-only"','-c','permissions.aexus-bot-readonly.network.enabled=true','-c',`permissions.aexus-bot-readonly.network.unix_sockets={${JSON.stringify(SOCKET_PATH)}="allow"}`]:[]
  const flags=[...controlFlags,...(!args.nativeWorker&&args.model?['-c',`model=${JSON.stringify(args.model)}`]:[]),...(!args.nativeWorker&&args.effort?['-c',`model_reasoning_effort=${JSON.stringify(args.effort)}`]:[]),...(!args.nativeWorker?['-c',`service_tier=${JSON.stringify(args.serviceTier??'default')}`,'-c','features.fast_mode=true']:[])]
  const environment={...childEnv(args.cwd,args.workRoot),...engineEnvironment('codex'),...(executor?{CODEX_EXEC_SERVER_URL:executor.url}:{})}
  const child=args.nativeRemote?spawnRemoteAgent(args.nativeRemote,'codex',[...flags,...(!args.nativeWorker?['--disable','multi_agent']:[]),'app-server','--listen','stdio://'],undefined,args.employeeId):spawnEmployeeProcess(args.employeeId,binary,[...(args.remote?nativeExecutionConfig():args.workRoot&&args.sandbox!=='danger-full-access'?workCodexConfig(args.cwd,args.permissionRoot??args.workRoot,localControl?SOCKET_PATH:undefined):[]),...flags,...(!args.nativeWorker?['--disable','multi_agent']:[]),'app-server'],
    {detached:args.nativeWorker&&process.platform!=='win32',cwd:args.remote?APP_HOME:args.cwd,env:args.nativeWorker?nativeWorkerEnv(environment):environment})
  args.onProcess?.(child)
  const ended=once(child,'close').catch(()=>{}),lines=protocolLines(child.stdout),lifetime=new AbortController()
  const pending=new Map<number,{resolve:(value:any)=>void;reject:(error:Error)=>void;timer:NodeJS.Timeout}>(),incoming=new Map<string|number,AbortController>()
  const fail=(error:Error)=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(error)}pending.clear();waiting?.reject(error)}
  const call=(method:string,params:unknown)=>new Promise<any>((resolve,reject)=>{
    if(dead)return reject(new Error('Codex connection closed'))
    const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(new Error(`${method} timed out`))},30000)
    pending.set(id,{resolve,reject,timer});child.stdin.write(protocolJson({id,method,params})+'\n')
  })
  child.stderr.on('data',data=>{stderr=(stderr+data).slice(-4000);console.error('[codex]',String(data).trim())});child.on('error',fail);child.stdin.on('error',fail)
  child.on('close',()=>{const background=working&&!waiting&&!closing;dead=true;working=false;turnId='';if(background)args.onEvent({kind:'background-turn',busy:false});fail(new Error(executor?.error()||stderr.trim()||'Working process stopped'));if(!closing)void close()})
  lines.on('line',line=>{
    let event:any;try{event=JSON.parse(line)}catch{return}
    if(event.id!==undefined&&event.method){
      if(waiting&&typeof event.params?.turnId==='string'&&['item/commandExecution/requestApproval','item/fileChange/requestApproval','tool/requestUserInput'].includes(event.method)){waiting.processing.add(event.params.turnId);receipt()}
      const controller=new AbortController(),parent=waiting?args.signal:lifetime.signal,cancel=()=>controller.abort();incoming.set(event.id,controller);parent.addEventListener('abort',cancel,{once:true});if(parent.aborted)cancel()
      const reply=(value:unknown)=>{if(incoming.get(event.id)===controller&&!child.stdin.destroyed&&!child.stdin.writableEnded)child.stdin.write(protocolJson(value)+'\n')}
      const cleanup=()=>{if(incoming.get(event.id)===controller)incoming.delete(event.id);parent.removeEventListener('abort',cancel)}
      if(args.onRequest)void args.onRequest(event.method,event.params,controller.signal).then(result=>reply({id:event.id,result}),error=>reply({id:event.id,error:{code:-32000,message:String(error)}})).finally(cleanup)
      else{reply({id:event.id,error:{code:-32601,message:'Interactive requests are unavailable'}});cleanup()}
      return
    }
    const waiter=pending.get(event.id)
    if(waiter){pending.delete(event.id);clearTimeout(waiter.timer);event.error?waiter.reject(new Error(event.error.message)):waiter.resolve(event.result);return}
    const p=event.params??{},item=p.item
    if(event.method==='serverRequest/resolved'){const controller=incoming.get(p.requestId);incoming.delete(p.requestId);controller?.abort()}
    if(event.method==='thread/started'&&(!threadId||p.thread?.id===threadId)){threadId=p.thread.id;args.onEvent({kind:'thread',threadId})}
    if(p.threadId&&threadId&&p.threadId!==threadId)return
    if(event.method==='thread/closed'){loaded=false;working=false;turnId='';waiting?.reject(new Error('原生会话已关闭，请重试连接'))}
    const processing=typeof p.delta==='string'&&p.delta.length>0&&['item/agentMessage/delta','item/plan/delta','item/reasoning/summaryTextDelta'].includes(event.method)
      ||event.method==='item/started'&&item&&['commandExecution','fileChange','mcpToolCall','webSearch','collabAgentToolCall','dynamicToolCall','imageGeneration','imageView','subAgentActivity'].includes(item.type)
      ||event.method==='item/completed'&&item&&(['agentMessage','plan'].includes(item.type)&&!!item.text||item.type==='reasoning'&&!![...(item.summary??[]),...(item.content??[])].join(''))
    if(waiting&&typeof p.turnId==='string'&&processing){waiting.processing.add(p.turnId);receipt()}
    const id=(value:string|undefined)=>value?`${p.turnId??turnId}:${value}`:undefined
    if(event.method==='item/agentMessage/delta'||event.method==='item/plan/delta')args.onEvent({kind:'text-delta',id:id(p.itemId)!,text:p.delta})
    if(event.method==='item/reasoning/summaryTextDelta')args.onEvent({kind:'reasoning-delta',id:id(p.itemId)!,text:p.delta})
    if(event.method==='item/commandExecution/outputDelta')args.onEvent({kind:'tool-delta',id:id(p.itemId)!,output:p.delta})
    const extraTool=item&&['mcpToolCall','webSearch','collabAgentToolCall','dynamicToolCall','imageGeneration','imageView','subAgentActivity'].includes(item.type)
    if(event.method==='item/started'&&extraTool)args.onEvent({kind:'tool-start',id:id(item.id)!,name:item.tool||item.type,command:JSON.stringify(item.arguments??item.action??item)})
    if(event.method==='item/completed'&&extraTool){
      args.onEvent({kind:'tool-end',id:id(item.id)!,name:item.tool||item.type,command:JSON.stringify(item.arguments??item.action??{}),output:JSON.stringify(item.result??item.contentItems??item.error??item),exitCode:item.status==='failed'||item.error?1:0})
      if(item.type==='collabAgentToolCall'&&item.tool==='spawnAgent')for(const childId of item.receiverThreadIds??[])args.onEvent({kind:'child-thread',threadId:childId})
    }
    if(event.method==='thread/tokenUsage/updated')args.onEvent({kind:'usage',usage:p.tokenUsage})
    if(event.method==='turn/started'){turnId=p.turn.id;working=true;if(waiting){waiting.turnId??=turnId;waiting.onTurnReady?.()}else args.onEvent({kind:'background-turn',busy:true});args.onEvent({kind:'turn-start'})}
    if(event.method==='item/started'&&['commandExecution','fileChange'].includes(item?.type))args.onEvent({kind:'tool-start',id:id(item.id)!,name:item.type==='fileChange'?'file_change':undefined,command:item.command||'apply_patch'})
    if(event.method==='item/completed'){
      if(['agentMessage','plan'].includes(item.type)&&item.text)args.onEvent({kind:'text',id:id(item.id),text:item.text})
      if(item.type==='exitedReviewMode'&&item.review)args.onEvent({kind:'text',id:id(item.id),text:typeof item.review==='string'?item.review:JSON.stringify(item.review,null,2)})
      if(item.type==='reasoning'){const text=[...(item.summary??[]),...(item.content??[])].join('\n');if(text)args.onEvent({kind:'reasoning',id:id(item.id),text})}
      if(item.type==='commandExecution')args.onEvent({kind:'tool-end',id:id(item.id)!,command:item.command,output:item.aggregatedOutput??'',exitCode:item.exitCode??null})
      if(item.type==='fileChange')args.onEvent({kind:'tool-end',id:id(item.id)!,name:'file_change',command:'apply_patch',output:JSON.stringify(item.changes),exitCode:item.status==='failed'?1:0})
    }
    if(compact&&(event.method==='thread/compacted'||event.method==='item/completed'&&item?.type==='contextCompaction')){working=false;args.onEvent({kind:'notice',level:'info',text:'上下文压缩完成'});waiting?.resolve()}
    if(event.method==='turn/completed'){
      working=false
      if(waiting&&(!p.turn.id||!waiting.turnId||waiting.turnId===p.turn.id)){turnId='';p.turn.status==='failed'?waiting.reject(new Error(p.turn.error?.message||'Turn failed')):waiting.resolve()}
      else{turnId='';args.onEvent({kind:'background-turn',busy:false})}
    }
    if(event.method==='error'){
      if(p.willRetry)args.onEvent({kind:'notice',level:'info',text:p.error?.message||'Codex 连接中断，正在重试…'})
      else{const error=new Error(p.error?.message||'Engine error');if(waiting)waiting.reject(error);else args.onEvent({kind:'notice',level:'error',text:error.message})}
    }
  })
  const close=()=>closing??=(async()=>{
    lifetime.abort();const requests=[...incoming.values()];incoming.clear();for(const c of requests)c.abort()
    const finish=async()=>{child.stdin.end();child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),1500);try{await ended}finally{clearTimeout(timer);lines.close()}}
    // Native Workers already enforce their owned tree in closeEntry. Employee
    // sessions need the same ownership capture before a parent can exit.
    if(initial.nativeWorker)await finish();else await closeWorkerProcesses([child],finish)
    for(const item of pending.values())clearTimeout(item.timer);pending.clear();await executor?.close()
  })()
  const abortStartup=()=>void close();initial.signal.addEventListener('abort',abortStartup,{once:true})
  let nativeConfig:Record<string,any>
  try{
  initial.signal.throwIfAborted()
  await call('initialize',{clientInfo:{name:'aexus_bot',version:'1'},capabilities:{experimentalApi:true,mcpServerOpenaiFormElicitation:true}});child.stdin.write(protocolJson({method:'initialized'})+'\n');releaseStartup()
  nativeConfig=(await call('config/read',{includeLayers:false,cwd:initial.nativeRemote?initial.cwd:codexControlCwd(initial.cwd,initial.remote)})).config??{}
  if(!configuredModel){
    configuredModel=nativeConfig.model
    if(!configuredModel){const catalog=await call('model/list',{limit:100});const model=(catalog.data??[]).find((item:any)=>item.isDefault)??catalog.data?.[0];configuredModel=model?.model??model?.id}
  }
  if(!configuredModel)throw Error('Codex 未返回可用默认模型；请在引擎设置中选择账户可用的模型')
  }catch(error){await close();throw error}finally{initial.signal.removeEventListener('abort',abortStartup)}
  return {close,call,threadId:()=>threadId,turnId:()=>turnId,alive:()=>!dead&&child.exitCode==null&&child.signalCode==null&&(!executor||executor.connected()),busy:()=>working,
    async run(next:Args,onTurnReady?:()=>void){
      args=next;turnId='';let killTimer:NodeJS.Timeout|undefined,effectivePrompt=args.prompt,clearFallback:(()=>void)|undefined
      const abort=()=>{if(threadId&&turnId)void call('turn/interrupt',{threadId,turnId}).catch(()=>{});else child.kill('SIGTERM');killTimer=setTimeout(()=>{if(args.signal.aborted&&working)void close()},1500)}
      args.signal.addEventListener('abort',abort,{once:true})
      try{
        args.signal.throwIfAborted()
        if(args.remote&&!args.nativeRemote)try{await call('environment/info',{environmentId:'remote'})}
        catch(error){throw new RemoteStartupError(error instanceof Error?error.message:String(error))}
        const environments=args.remote&&!args.nativeRemote?[{environmentId:'remote',cwd:args.remote.directory,runtimeWorkspaceRoots:[args.remote.directory]}]:undefined
        const controlCwd=args.nativeRemote?args.cwd:codexControlCwd(args.cwd,args.remote),windows=args.remote?.os==='windows'
        const sandbox=args.remote&&(windows||args.remoteAdmin&&!args.planMode)?'danger-full-access':args.sandbox
        const permissionProfile=args.workRoot&&args.sandbox!=='danger-full-access'?'aexus-bot-work':localControl&&args.sandbox==='read-only'?'aexus-bot-readonly':undefined
        const policy=permissionProfile?{permissions:permissionProfile}:{sandboxPolicy:{type:sandbox==='workspace-write'?'workspaceWrite':sandbox==='read-only'?'readOnly':'dangerFullAccess',...(sandbox==='workspace-write'?{writableRoots:[controlCwd],networkAccess:true,excludeTmpdirEnvVar:true,excludeSlashTmp:true}:{})}}
        const saved=args.employeeId?readStore().sessions.find(card=>card.id===args.employeeId):undefined
        const bootstrap=saved?employeeInstructions(saved,readStore()):undefined
        const phase=args.acknowledging?'acknowledgment':args.initializing?'initialization':'work',reading=phase!=='work'
        if(loaded&&(phase!==loadedPhase||(bootstrap??'')!==loadedInstructions||(permissionProfile??sandbox)!==loadedPolicy)){
          // Reloading an actor can release its background terminals. Never terminate
          // employee work just to switch the reading-stage tool catalog.
          const terminals=await call('thread/backgroundTerminals/list',{threadId,limit:1})
          if(!Array.isArray(terminals.data))throw Error('This Codex runtime cannot verify background terminal safety')
          if(terminals.data.length)throw Error('Finish or stop the existing Codex background terminals before initialization or shared-message reading; no terminal was stopped.')
          if(reading&&!restoreEnvironments){
            const original=(await call('thread/read',{threadId,includeTurns:false})).thread?.environments
            if(!Array.isArray(original))throw Error('This Codex runtime cannot isolate reading from workspace tools')
            restoreEnvironments=original
          }
          await call('thread/unsubscribe',{threadId});loaded=false
        }
        if(!loaded){
          const options:{config?:Record<string,unknown>;[key:string]:unknown}={cwd:controlCwd,...(bootstrap?{developerInstructions:bootstrap}:{}),model:args.model||configuredModel,approvalPolicy:args.approvalPolicy??'never',serviceTier:args.serviceTier??null,...(permissionProfile?{permissions:permissionProfile}:{sandbox}),...(args.remote&&!args.nativeRemote?{config:{'skills.include_instructions':false,'skills.bundled.enabled':false,'include_apps_instructions':false,'memories.use_memories':false,'memories.generate_memories':false,'features.memories':false,'features.chronicle':false,'features.plugins':false,'features.apps':false,'features.hooks':false,'features.multi_agent':false}}:{})}
          if(reading){
            if(args.initializing&&!args.discussionUrl)throw Error('The initialization documentation tool is unavailable')
            options.config={...options.config,
              'skills.include_instructions':false,'skills.bundled.enabled':false,'include_apps_instructions':false,
              'memories.use_memories':false,'memories.generate_memories':false,'features.memories':false,
              'features.chronicle':false,'features.plugins':false,'features.apps':false,'features.hooks':false,
              'features.multi_agent':false,'features.multi_agent_v2':false,'agents.enabled':false,'agents.max_depth':0,
              ...Object.fromEntries(Object.keys(nativeConfig.mcp_servers??{}).map(name=>[`mcp_servers.${name}.enabled`,false]))
            }
          }
          if(args.discussionUrl){const names=phase==='acknowledgment'?[]:phase==='initialization'?[DOCUMENTATION_TOOL.name]:[DOCUMENTATION_TOOL.name,API_TOOL.name,DISCUSSION_TOOL.name];options.config={...options.config,'mcp_servers.aexus_bot':{enabled:names.length>0,url:args.discussionUrl,enabled_tools:names,tools:Object.fromEntries(names.map(name=>[name,{approval_mode:'approve'}]))}}}
          // Employee clones must own their history so removing one employee cannot invalidate another.
          const resumeId=threadId||args.resumeId
          let started:any
          if(resumeId){
            try{
              started=await call('thread/resume',{threadId:resumeId,...options})
            }catch(resumeError){
              if(!reading&&args.employeeId){
                const employeeCtx=await import('./employee-context')
                if(employeeCtx.activateClonedContextFallback(args.employeeId)){
                  threadId=''
                  const fallbackPrompt=employeeCtx.prepareInlineClonedContextFallback(args.employeeId)
                  if(fallbackPrompt){
                    effectivePrompt=effectivePrompt?`${fallbackPrompt}\n\n${effectivePrompt}`:fallbackPrompt
                    const cardId=args.employeeId
                    clearFallback=()=>employeeCtx.clearInlineClonedContextFallback(cardId)
                  }
                  started=await call('thread/start',{...options,environments,historyMode:'legacy'})
                }else throw resumeError
              }else throw resumeError
            }
          }else started=await call('thread/start',{...options,environments,historyMode:'legacy'})
          threadId=started.thread.id;loaded=true;loadedInstructions=bootstrap??'';loadedPolicy=permissionProfile??sandbox;loadedPhase=phase;args.onEvent({kind:'thread',threadId})
        }
        if(reading&&!restoreEnvironments){
          const original=(await call('thread/read',{threadId,includeTurns:false})).thread?.environments
          if(!Array.isArray(original))throw Error('This Codex runtime cannot isolate reading from workspace tools')
          restoreEnvironments=original
        }
        const turnEnvironments=reading?[]:restoreEnvironments??environments
        const settings={threadId,cwd:controlCwd,model:args.model||configuredModel,effort:args.effort??null,serviceTier:args.serviceTier??null,approvalPolicy:args.approvalPolicy??'never',collaborationMode:{mode:args.planMode?'plan':'default',settings:{model:args.model||configuredModel,reasoning_effort:args.effort??null,developer_instructions:null}},...policy}
        await call('thread/settings/update',settings);args.signal.throwIfAborted()
        const action=args.prompt.match(/^\/(compact|review)(?:\s+([\s\S]*))?$/);compact=action?.[1]==='compact'
        if(restoreEnvironments&&!reading&&action)throw Error('Send a regular message to restore the workspace before using /review or /compact after an acknowledgment.')
        const target=action?.[2]?.startsWith('--base ')?{type:'baseBranch',branch:action[2].slice(7).trim()}:action?.[2]?.startsWith('--commit ')?{type:'commit',sha:action[2].slice(9).trim(),title:null}:action?.[2]?{type:'custom',instructions:action[2]}:{type:'uncommittedChanges'}
        await new Promise<void>((resolve,reject)=>{
          const current={resolve,reject,processing:new Set<string>(),onTurnReady:!reading&&!compact?onTurnReady:undefined} as NonNullable<typeof waiting>;waiting=current;working=true
          const operation=compact?call('thread/compact/start',{threadId}):action?.[1]==='review'?call('review/start',{threadId,delivery:'inline',target}):call('turn/start',{...settings,environments:turnEnvironments,input:[...(effectivePrompt?[{type:'text',text:effectivePrompt}]:[]),...(args.images??[]).map(image=>({type:'image',url:`data:${image.mimeType};base64,${image.data}`}))]})
          void operation.then(result=>{if(result.turn){turnId=result.turn.id;if(waiting===current){current.turnId=turnId;current.acceptedTurnId=turnId;if(!reading&&!action)restoreEnvironments=undefined;receipt();current.onTurnReady?.()}}if(args.signal.aborted)abort()},reject)
        })
      }catch(error){clearFallback?.();working=false;throw error}finally{clearTimeout(killTimer);turnId='';working=false;waiting=undefined;args.signal.removeEventListener('abort',abort)}
    }
  }
  }finally{releaseStartup()}
}
