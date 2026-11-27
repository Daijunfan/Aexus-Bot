import {nativeFixture} from './native-fixture.mjs'
// Regression test for laptop sleep/App-Nap calendar catch-up, legacy graceSeconds migration,
// newest-first multi-slot wakeup ordering, and within-grace busy deferral.
// Isolated temporary AEXUS_BOT_HOME, no GUI windows, zero paid model calls.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawn,execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {build} from 'esbuild'
import assert from 'node:assert/strict'

const root=path.resolve(import.meta.dirname,'..')
const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ac-sch-wake-')))
const exec=promisify(execFile)
let passed=0
const ok=(condition,message)=>{assert.ok(condition,message);console.log('PASS '+message);passed++}

const sdk=path.join(temp,'sdk.mjs')
const binary=path.join(temp,'codex')
const executionOrderFile=path.join(temp,'execution-order.jsonl')
const holdGate=path.join(temp,'hold.gate')

fs.writeFileSync(sdk,String.raw`export const createSdkMcpServer=o=>o;export const tool=(n,d,s,h)=>({name:n,handler:h});export const deleteSession=async()=>{};export const forkSession=async()=>{throw Error('unused')};export function query(){throw Error('unused')}`)
fs.writeFileSync(binary,String.raw`#!/usr/bin/env node
const fs=require('node:fs');
let text='';
process.stdin.on('data',c=>text+=c);
process.stdin.on('end',async()=>{
  while(/^\[(Aexus context update|Aexus message source|Current message delivery contract)\]\n/.test(text)){
    text=text.slice(text.indexOf('\n\n')+2);
  }
  console.log(JSON.stringify({type:'turn.started'}));
  fs.appendFileSync(${JSON.stringify(executionOrderFile)},JSON.stringify({prompt:text,at:Date.now(),cwd:process.cwd()})+'\n');
  if(text.startsWith('SLOT_1220')){
    await new Promise(r=>setTimeout(r,260));
  }
  if(text==='HOLD_UNTIL_GATE'){
    while(fs.existsSync(${JSON.stringify(holdGate)})){
      await new Promise(r=>setTimeout(r,40));
    }
  }
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',id:'reply',text:'Done: '+text}}));
  console.log(JSON.stringify({type:'turn.completed'}));
});`,{mode:0o755})

fs.symlinkSync(path.join(root,'node_modules'),path.join(temp,'node_modules'),'dir')
const entry=path.join(temp,'service.cjs')
await build({
  entryPoints:[path.join(root,'src/main/daemon.ts')],
  bundle:true,
  platform:'node',
  format:'cjs',
  outfile:entry,
  alias:{'@anthropic-ai/claude-agent-sdk':sdk},
  external:['@napi-rs/canvas','pdfjs-dist'],
  define:{__AGENTS_PROJECT_ROOT__:JSON.stringify(root)},
  logLevel:'silent',
})

const adapter=nativeFixture(binary)
fs.writeFileSync(adapter,fs.readFileSync(adapter,'utf8')
  .replace("if(r.method==='turn/interrupt')","if(r.method==='thread/read'){emit({id:r.id,result:{thread:{id:thread,cwd:options.cwd,environments:[{environmentId:'local',cwd:options.cwd,runtimeWorkspaceRoots:[options.cwd]}],turns:[]}}});return}\nif(r.method==='thread/backgroundTerminals/list'){emit({id:r.id,result:{data:[],nextCursor:null}});return}\nif(r.method==='turn/interrupt')")
  .replace('const config=[];',`const initialization=(p.input||[]).some(item=>item.text?.includes('[Aexus initialization]'));
if(initialization){void(async()=>{const url=options.config?.['mcp_servers.aexus_bot']?.url;if(!url)throw Error('Missing native documentation transport');for(const operation of ['identity','index']){const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:'wake-init-'+operation,method:'tools/call',params:{name:'aexus_bot_documentation',arguments:{operation}}})});const reply=await response.json();if(!response.ok||reply.error||reply.result?.isError)throw Error(JSON.stringify(reply));}emit({method:'item/completed',params:{item:{type:'agentMessage',id:'bootstrap',text:'OK'}}});emit({method:'turn/completed',params:{turn:{id:turn,status:'completed'}}});})().catch(error=>emit({method:'turn/completed',params:{turn:{id:turn,status:'failed',error:{message:error.message}}}}));return}
const config=[];`))

const env={
  ...process.env,
  AEXUS_BOT_HOME:path.join(temp,'state'),
  AEXUS_BOT_PROJECTS:path.join(temp,'projects'),
  AEXUS_BOT_BUILTIN_PLUGINS:path.join(root,'build/plugins'),
  CLAUDE_CONFIG_DIR:path.join(temp,'claude'),
  CODEX_HOME:path.join(temp,'codex-home'),
  AEXUS_BOT_WORKSPACES:path.join(temp,'workspaces'),
  CODEX_BIN:adapter,
}

let service,done,log=''
const launch=()=>{
  service=spawn(process.execPath,[entry],{env,stdio:['ignore','ignore','pipe']})
  service.stderr.on('data',d=>log+=d)
  done=new Promise(resolve=>service.once('exit',resolve))
}
const cli=async(...args)=>{
  const raw=await exec(process.execPath,[path.join(root,'bin/agents'),...args,'--json'],{env,timeout:15000})
  const result=JSON.parse(raw.stdout)
  assert.ok(result.ok,result.error)
  return result.data
}
const until=async(fn,label='condition')=>{
  for(let i=0;i<220;i++){
    const result=await fn()
    if(result)return result
    await new Promise(r=>setTimeout(r,35))
  }
  throw new Error('Timed out waiting for '+label+'\n'+log)
}
const employeeReady=id=>until(async()=>{
  const state=(await cli('session','status','--employee',id))[0]?.initialization
  if(state?.status==='failed')throw Error(state.error)
  return state?.status==='ready'
},'employeeReady:'+id)
const ready=()=>until(async()=>{try{return (await cli('schedule','status')).running}catch{return false}},'scheduler ready')
const stop=async(signal='SIGTERM')=>{service.kill(signal);await done}
const history=id=>cli('schedule','history',id)

try{
  launch()
  await ready()
  const observer=await cli('card','create','--title','新闻观察员','--engine','codex','--model','gpt-5.6-luna','--effort','low')
  const erwin=await cli('card','create','--title','埃尔文','--engine','codex','--model','gpt-5.6-luna','--effort','low')
  await Promise.all([employeeReady(observer.id),employeeReady(erwin.id)])

  // 1. Default graceSeconds: calendar weekly/monthly -> 43200 (12h), interval/once -> 60, explicit weekly 60 -> 60
  const job0840=await cli('schedule','create','--spec',JSON.stringify({
    name:'新闻简报·08:40',
    action:{type:'agent',employeeId:observer.id,prompt:'SLOT_0840',model:'gpt-5.6-luna',effort:'low'},
    rule:{kind:'weekly',time:'08:40',days:[1,2,3,4,5,6,7],timezone:'Asia/Shanghai'},
    enabled:false,
  }))
  const job1220=await cli('schedule','create','--spec',JSON.stringify({
    name:'新闻简报·12:20',
    action:{type:'agent',employeeId:observer.id,prompt:'SLOT_1220',model:'gpt-5.6-luna',effort:'low'},
    rule:{kind:'weekly',time:'12:20',days:[1,2,3,4,5,6,7],timezone:'Asia/Shanghai'},
    enabled:false,
  }))
  const job0700=await cli('schedule','create','--spec',JSON.stringify({
    name:'外刊日报·07:00',
    action:{type:'agent',employeeId:erwin.id,prompt:'SLOT_0700',model:'gpt-5.6-luna',effort:'low'},
    rule:{kind:'weekly',time:'07:00',days:[1,2,3,4,5,6,7],timezone:'Asia/Shanghai'},
    enabled:false,
  }))
  const jobOvernight=await cli('schedule','create','--spec',JSON.stringify({
    name:'昨日过期简报',
    action:{type:'agent',employeeId:erwin.id,prompt:'SLOT_STALE_15H',model:'gpt-5.6-luna',effort:'low'},
    rule:{kind:'weekly',time:'18:00',days:[1,2,3,4,5,6,7],timezone:'Asia/Shanghai'},
    enabled:false,
  }))
  const jobExplicitShortGrace=await cli('schedule','create','--spec',JSON.stringify({
    name:'显式短宽限周任务',
    action:{type:'agent',employeeId:erwin.id,prompt:'SLOT_EXPLICIT_60',model:'gpt-5.6-luna',effort:'low'},
    rule:{kind:'weekly',time:'09:00',days:[1,2,3,4,5,6,7],timezone:'Asia/Shanghai'},
    graceSeconds:60,
    enabled:false,
  }))
  const jobInterval=await cli('schedule','create','--spec',JSON.stringify({
    name:'固定间隔心跳',
    action:{type:'agent',employeeId:erwin.id,prompt:'SLOT_INTERVAL',model:'gpt-5.6-luna',effort:'low'},
    rule:{kind:'interval',everySeconds:3600},
    enabled:false,
  }))

  ok(job0840.graceSeconds===43200&&job1220.graceSeconds===43200,'weekly calendar schedules default to 43200s (12h) catch-up grace')
  ok(jobExplicitShortGrace.graceSeconds===60&&jobExplicitShortGrace.graceExplicit===true,'explicit graceSeconds:60 on a weekly job is preserved')
  ok(jobInterval.graceSeconds===60,'interval schedules retain 60s default grace')

  // 2. Simulate legacy schedules.json (graceSeconds: 60 without graceExplicit) + laptop waking up hours late!
  await stop()
  const schedulesPath=path.join(env.AEXUS_BOT_HOME,'schedules.json')
  const saved=JSON.parse(fs.readFileSync(schedulesPath,'utf8'))
  const now=Date.now()
  for(const j of saved.jobs){
    if([job0840.id,job1220.id,job0700.id,jobOvernight.id].includes(j.id)){
      // Legacy pre-fix state: graceSeconds was 60 and graceExplicit was absent
      j.graceSeconds=60
      delete j.graceExplicit
      j.enabled=true
    }
    if(j.id===job0840.id)j.nextAt=new Date(now-(4*3600+39*60)*1000).toISOString() // 4h39m overdue
    if(j.id===job1220.id)j.nextAt=new Date(now-59*60*1000).toISOString()          // 59m overdue (newer!)
    if(j.id===job0700.id)j.nextAt=new Date(now-(6*3600+19*60)*1000).toISOString() // 6h19m overdue
    if(j.id===jobOvernight.id)j.nextAt=new Date(now-15*3600*1000).toISOString()   // 15h overdue (>12h -> skip)
  }
  fs.writeFileSync(schedulesPath,JSON.stringify(saved))

  launch()
  await ready()

  // Verify legacy calendar schedules migrated to 43200 while explicit 60 & interval stayed 60
  ok((await cli('schedule','get',job0840.id)).graceSeconds===43200,'legacy weekly schedule migrates graceSeconds 60 -> 43200 on startup')
  ok((await cli('schedule','get',jobExplicitShortGrace.id)).graceSeconds===60,'explicit weekly graceSeconds:60 is not overwritten on startup')
  ok((await cli('schedule','get',jobInterval.id)).graceSeconds===60,'interval graceSeconds:60 is not overwritten on startup')

  // Overnight stale (>12h) job skips immediately without running
  const staleRun=await until(async()=>(await history(jobOvernight.id))[0],'overnight stale skip')
  ok(staleRun.status==='skipped'&&/outside graceSeconds/.test(staleRun.message??''),'15h-overdue yesterday slot skips cleanly without backlog burst')

  // Same-day overdue slots catch up, and observer runs newest (12:20) BEFORE older (08:40) without busy-skip collision!
  const [run1220,run0840,run0700]=await Promise.all([
    until(async()=>{const r=(await history(job1220.id))[0];return r&&r.status!=='running'?r:false},'job1220 finish'),
    until(async()=>{const r=(await history(job0840.id))[0];return r&&r.status!=='running'?r:false},'job0840 finish'),
    until(async()=>{const r=(await history(job0700.id))[0];return r&&r.status!=='running'?r:false},'job0700 finish'),
  ])
  ok(run1220.status==='succeeded'&&run0840.status==='succeeded'&&run0700.status==='succeeded','all same-day sleep-delayed daily jobs catch up and succeed instead of skipping')

  const calls=fs.readFileSync(executionOrderFile,'utf8').trim().split('\n').map(JSON.parse)
  const idx1220=calls.findIndex(c=>c.prompt==='SLOT_1220')
  const idx0840=calls.findIndex(c=>c.prompt==='SLOT_0840')
  ok(idx1220>=0&&idx0840>idx1220,'newest overdue slot (12:20) launches first and older due slot (08:40) defers until idle')

  // 3. Transient live manual turn at trigger time defers within graceSeconds and runs right after manual turn ends
  fs.writeFileSync(holdGate,'1')
  const live=await cli('session','open',observer.id)
  await cli('session','send',live.sessionId,'HOLD_UNTIL_GATE')
  await until(async()=>(await cli('session','snapshot',live.sessionId)).busy,'manual turn busy')

  const deferredOnce=await cli('schedule','create','--spec',JSON.stringify({
    name:'忙碌顺延测试',
    action:{type:'agent',employeeId:observer.id,prompt:'DEFERRED_AFTER_BUSY',model:'gpt-5.6-luna',effort:'low'},
    rule:{kind:'once',at:new Date(Date.now()+400).toISOString()},
    graceSeconds:30,
    enabled:true,
  }))
  await new Promise(r=>setTimeout(r,900))
  // Must NOT interrupt manual work and must NOT have burned the occurrence yet while within graceSeconds!
  ok((await cli('session','snapshot',live.sessionId)).busy&&(await history(deferredOnce.id)).length===0,'due task waits quietly while employee finishes live turn within graceSeconds')

  // Release manual turn -> deferred scheduled task fires automatically!
  fs.rmSync(holdGate,{force:true})
  const deferredResult=await until(async()=>{const r=(await history(deferredOnce.id))[0];return r&&r.status!=='running'?r:false},'deferredOnce finish')
  ok(deferredResult.status==='succeeded','deferred task launches automatically as soon as employee becomes idle')

  // 4. If employee stays busy past graceSeconds, occurrence audits skipped with busy reason and advances
  fs.writeFileSync(holdGate,'1')
  await cli('session','send',live.sessionId,'HOLD_UNTIL_GATE')
  await until(async()=>(await cli('session','snapshot',live.sessionId)).busy,'second manual turn busy')
  const expiredBusy=await cli('schedule','create','--spec',JSON.stringify({
    name:'超宽限忙碌跳过测试',
    action:{type:'agent',employeeId:observer.id,prompt:'NEVER_RUNS_PAST_GRACE',model:'gpt-5.6-luna',effort:'low'},
    rule:{kind:'once',at:new Date(Date.now()+300).toISOString()},
    graceSeconds:1,
    enabled:true,
  }))
  const expiredRun=await until(async()=>{const r=(await history(expiredBusy.id))[0];return r&&r.status!=='running'?r:false},'expiredBusy skip')
  ok(expiredRun.status==='skipped'&&/busy/i.test(expiredRun.message??'')&&/outside graceSeconds/.test(expiredRun.message??''),'task still busy past graceSeconds audits skipped and does not queue forever')
  fs.rmSync(holdGate,{force:true})
  await until(async()=>!(await cli('session','snapshot',live.sessionId)).busy,'manual turn drained')
  await cli('session','close',live.sessionId)

  // 5. Graceful app stop/restart (SIGTERM -> stopScheduler) during an active automatic scheduled run re-arms nextAt within graceSeconds!
  fs.writeFileSync(holdGate,'1')
  const restartResilient=await cli('schedule','create','--spec',JSON.stringify({
    name:'新闻简报·优雅重启续跑测试',
    action:{type:'agent',employeeId:observer.id,prompt:'HOLD_UNTIL_GATE',model:'gpt-5.6-luna',effort:'low'},
    rule:{kind:'once',at:new Date(Date.now()+350).toISOString()},
    graceSeconds:120,
    enabled:true,
  }))
  await until(async()=>(await history(restartResilient.id))[0]?.status==='running','scheduled run started before graceful stop')
  await stop('SIGTERM')
  fs.rmSync(holdGate,{force:true})
  launch()
  await ready()
  const resumedRuns=await until(async()=>{
    const list=await history(restartResilient.id)
    return list.some(r=>r.status==='succeeded')&&list.some(r=>r.status==='cancelled'&&/Service is stopping/.test(r.message??''))?list:false
  },'resumed scheduled run after graceful restart')
  ok(Array.isArray(resumedRuns)&&resumedRuns.length===2,'graceful app stop/restart re-arms in-flight scheduled run within graceSeconds instead of dropping today’s slot')

  console.log(`PASS=${passed} FAIL=0 — sleep catch-up, migration, busy-deferral & graceful-restart rearm verified`)
}catch(error){
  console.error(log)
  throw error
}finally{
  fs.rmSync(holdGate,{force:true})
  if(service?.exitCode===null)await stop()
  fs.rmSync(temp,{recursive:true,force:true})
}
